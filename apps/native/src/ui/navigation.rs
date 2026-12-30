use super::*;
use gpui_kit::{
    assets::IconName as Symbol,
    component::{Icon, scroll::ScrollableElement as _},
};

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
    pub(super) fn rail_width(&self) -> Pixels {
        px(if self.prefs.compact_nav { 68. } else { 202. })
    }

    pub(super) fn tutor_fills_body(&self, w: &Window) -> bool {
        self.tutor_expanded || self.tutor_needs_full_width(w)
    }
    pub(super) fn tutor_needs_full_width(&self, w: &Window) -> bool {
        w.viewport_size().width - self.rail_width() < px(854.)
    }

    fn nav_button(&self, panel: Panel, cx: &Context<Self>) -> Button {
        let ink = self.ink();
        let selected = panel == self.route.panel();
        let compact = self.prefs.compact_nav;
        let settings = panel == Panel::Settings;
        let label = self
            .loaded
            .as_ref()
            .filter(|_| settings)
            .map(|l| l.progress.profile.goals.display_name.clone())
            .unwrap_or_else(|| panel.title().into());
        let icon = if settings && !compact {
            Symbol::UserRound
        } else {
            panel.icon()
        };
        Button::new(("nav", panel as usize))
            .ghost()
            .w_full()
            .h(px(if settings { 40. } else { 34. }))
            .accessibility_label(panel.title())
            .when_else(compact, |b| b.tooltip(panel.title()), |b| b.justify_start())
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
                        row.w(px(148.))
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
            .when(settings, |b| b.tooltip(panel.title()))
            .disabled(self.writing())
            .on_click(cx.listener(move |s, _, w, cx| {
                w.focus(&s.focus, cx);
                if s.tutor_fills_body(w) {
                    s.tutor_expanded = false;
                    s.tutors.show(None, cx);
                }
                s.open(Route::Main(panel), cx);
            }))
    }

    pub(super) fn sidebar(&self, cx: &Context<Self>) -> Div {
        let ink = self.ink();
        let compact = self.prefs.compact_nav;
        v_flex()
            .h_full()
            .w(self.rail_width())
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
                    .children(Panel::GROUPS.iter().map(|(label, panels)| {
                        v_flex()
                            .flex_shrink_0()
                            .gap_0p5()
                            .when_else(
                                compact,
                                |col| col.child(div().h(px(1.)).my_2().mx_2().bg(ink.line)),
                                |col| {
                                    col.child(
                                        div()
                                            .px_3()
                                            .pt_2()
                                            .pb_1()
                                            .text_xs()
                                            .text_color(ink.muted)
                                            .child(*label),
                                    )
                                },
                            )
                            .children(panels.iter().map(|p| self.nav_button(*p, cx)))
                    })),
            )
            .child(
                div()
                    .p_3()
                    .border_t_1()
                    .border_color(ink.line)
                    .child(self.nav_button(Panel::Settings, cx)),
            )
    }
}
