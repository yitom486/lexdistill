use super::*;
use crate::preferences::Palette;
use gpui_kit::{
    assets::IconName as Symbol,
    base::ElementExt,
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
        let room = w.viewport_size().width - self.nav_size(w);
        let (icon, label) = if !self.prefs.pinned_nav {
            (Symbol::PanelLeftOpen, "固定侧栏")
        } else {
            (Symbol::PanelLeftClose, "隐藏侧栏")
        };
        let languages = [
            (Language::En, "英语"),
            (Language::Ja, "日语"),
            (Language::Ko, "韩语"),
        ];
        h_flex()
            .h(px(64.))
            .w_full()
            .px(if room < px(740.) { px(8.) } else { px(20.) })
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
                                pinned_nav: !s.prefs.pinned_nav,
                                ..s.prefs
                            },
                            cx,
                        )
                    })),
            )
            .when(!self.prefs.pinned_nav, |r| {
                r.child(
                    Button::new("home")
                        .ghost()
                        .icon(Symbol::Layers)
                        .text_color(ink.active)
                        .when(room >= px(990.), |b| b.label("LexDistill"))
                        .tooltip("回到复习")
                        .accessibility_label("回到复习")
                        .disabled(self.writing())
                        .on_click(
                            cx.listener(|s, _, w, cx| {
                                s.navigate(Route::Main(Panel::Review), w, cx)
                            }),
                        ),
                )
            })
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
            .child(
                h_flex().min_w_0().flex_1().justify_center().child(
                    div()
                        .relative()
                        .flex_1()
                        .max_w(px(390.))
                        .child(
                            Button::new("all-tools")
                                .outline()
                                .h(px(36.))
                                .w_full()
                                .max_w(px(390.))
                                .bg(ink.canvas)
                                .accessibility_label("全部工具与导师提问")
                                .tooltip("全部工具与导师提问 · Ctrl+K")
                                .child(
                                    h_flex()
                                        .flex_1()
                                        .min_w_0()
                                        .gap_2()
                                        .child(
                                            Icon::new(Symbol::Search)
                                                .small()
                                                .text_color(ink.active),
                                        )
                                        .child(div().text_sm().child("全部工具"))
                                        .when(room >= px(930.), |r| {
                                            r.child(
                                                div()
                                                    .text_sm()
                                                    .text_color(ink.muted)
                                                    .child("·  搜索或问 AI"),
                                            )
                                        })
                                        .when(room >= px(770.), |r| {
                                            r.child(div().flex_1()).child(
                                                div()
                                                    .text_xs()
                                                    .text_color(ink.muted)
                                                    .child("Ctrl+K"),
                                            )
                                        }),
                                )
                                .disabled(self.busy())
                                .on_click(cx.listener(|s, _, w, cx| s.show_tools(w, cx))),
                        )
                        .keep_text_selection("tools-selection"),
                ),
            )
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
            .when(room >= px(800.), |r| {
                r.child(div().mx_2().w(px(1.)).h(px(18.)).bg(ink.line))
            })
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
