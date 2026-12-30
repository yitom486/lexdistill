use super::*;
use crate::preferences::Palette;
use gpui_kit::{
    assets::IconName as Symbol,
    component::{Icon, popover::Popover},
};

impl StudyApp {
    fn palette_picker(&self, cx: &Context<Self>) -> Popover {
        let app = cx.weak_entity();
        let prefs = self.prefs;
        let ink = self.ink();
        Popover::new("palette-picker")
            .anchor(Anchor::TopRight)
            .trigger(
                Button::new("appearance")
                    .ghost()
                    .icon(Symbol::Palette)
                    .accessibility_label("主题配色")
                    .tooltip("主题配色")
                    .disabled(self.writing()),
            )
            .content(move |_, _, cx| {
                v_flex()
                    .w(px(144.))
                    .gap_1()
                    .child(
                        div()
                            .px_3()
                            .py_1()
                            .text_xs()
                            .text_color(ink.muted)
                            .child("主题配色"),
                    )
                    .children(
                        Palette::ALL
                            .into_iter()
                            .enumerate()
                            .map(|(i, (palette, label))| {
                                let app = app.clone();
                                let selected = palette == prefs.palette;
                                Button::new(("palette", i))
                                    .ghost()
                                    .justify_start()
                                    .accessibility_label(label)
                                    .when(selected, |b| b.bg(ink.subtle))
                                    .child(
                                        h_flex()
                                            .w(px(114.))
                                            .gap_3()
                                            .child(
                                                div()
                                                    .size(px(14.))
                                                    .rounded_full()
                                                    .bg(palette.swatch(prefs.dark)),
                                            )
                                            .child(div().flex_1().child(label))
                                            .when(selected, |r| {
                                                r.child(
                                                    Icon::new(Symbol::Check)
                                                        .small()
                                                        .text_color(ink.active),
                                                )
                                            }),
                                    )
                                    .on_click(cx.listener(move |popover, _, window, cx| {
                                        let _ = app.update(cx, |s, cx| {
                                            s.change_prefs(Preferences { palette, ..s.prefs }, cx)
                                        });
                                        popover.dismiss(window, cx);
                                    }))
                            }),
                    )
            })
    }

    pub(super) fn toolbar(&self, w: &Window, cx: &Context<Self>) -> Div {
        let ink = self.ink();
        let mode = if self.prefs.dark {
            "浅色模式"
        } else {
            "深色模式"
        };
        let (icon, label) = if self.prefs.compact_nav {
            (Symbol::PanelLeftOpen, "展开导航")
        } else {
            (Symbol::PanelLeftClose, "收起导航")
        };
        let languages = [
            (Language::En, "英语"),
            (Language::Ja, "日语"),
            (Language::Ko, "韩语"),
        ];
        h_flex()
            .h(px(64.))
            .w_full()
            .px_5()
            .flex_shrink_0()
            .gap_2()
            .bg(ink.panel)
            .border_b_1()
            .border_color(ink.line)
            .child(
                Button::new("toggle-sidebar")
                    .ghost()
                    .icon(icon)
                    .tooltip(label)
                    .accessibility_label(label)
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
            .child(div().mx_1().w(px(1.)).h(px(18.)).bg(ink.line))
            .child(h_flex().bg(ink.canvas).rounded_lg().p_1().gap_1().children(
                languages.into_iter().enumerate().map(|(i, (lang, label))| {
                    Button::new(("language", i))
                        .small()
                        .ghost()
                        .label(label)
                        .w(px(54.))
                        .when(lang == self.prefs.lang, |b| {
                            b.bg(ink.panel).text_color(ink.active).shadow_sm()
                        })
                        .disabled(self.writing())
                        .on_click(cx.listener(move |s, _, w, cx| {
                            if lang != s.prefs.lang {
                                w.focus(&s.focus, cx);
                                s.change_prefs(Preferences { lang, ..s.prefs }, cx);
                            }
                        }))
                }),
            ))
            .child(div().flex_1())
            .child(
                Button::new("reload")
                    .ghost()
                    .icon(Symbol::RefreshCw)
                    .tooltip("重新读取")
                    .accessibility_label("重新读取")
                    .disabled(self.busy())
                    .on_click(cx.listener(|s, _, _, cx| s.refresh(cx))),
            )
            .child(self.palette_picker(cx))
            .child(
                Button::new("toggle-mode")
                    .ghost()
                    .icon(if self.prefs.dark {
                        Symbol::Sun
                    } else {
                        Symbol::Moon
                    })
                    .tooltip(mode)
                    .accessibility_label(mode)
                    .disabled(self.writing())
                    .on_click(cx.listener(|s, _, _, cx| {
                        s.change_prefs(
                            Preferences {
                                dark: !s.prefs.dark,
                                ..s.prefs
                            },
                            cx,
                        )
                    })),
            )
            .child(div().mx_2().w(px(1.)).h(px(18.)).bg(ink.line))
            .when(self.tutors.open() && !self.tutor_needs_full_width(w), |r| {
                let (icon, label) = if self.tutor_expanded {
                    (Symbol::Minimize, "恢复并排学习")
                } else {
                    (Symbol::Maximize, "展开导师阅读")
                };
                r.child(
                    Button::new("expand-tutor")
                        .ghost()
                        .icon(icon)
                        .tooltip(label)
                        .accessibility_label(label)
                        .on_click(cx.listener(|s, _, _, cx| {
                            s.tutor_expanded = !s.tutor_expanded;
                            cx.notify();
                        })),
                )
            })
            .child(
                Button::new("toggle-tutor")
                    .primary()
                    .h(px(34.))
                    .icon(Symbol::Sparkles)
                    .label(if self.tutors.open() {
                        "收起导师"
                    } else {
                        "AI 导师"
                    })
                    .on_click(cx.listener(|s, _, w, cx| {
                        w.focus(&s.focus, cx);
                        let show = (!s.tutors.open()).then_some(s.prefs.lang);
                        s.tutor_expanded = false;
                        s.tutors.show(show, cx);
                        cx.notify();
                    })),
            )
    }
}
