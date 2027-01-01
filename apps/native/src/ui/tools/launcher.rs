use super::*;
use gpui_kit::component::{Icon, scroll::ScrollableElement as _};

struct Launcher {
    host: WeakEntity<StudyApp>,
    lang: Language,
    source: Option<Source>,
    error: Option<&'static str>,
    input: Entity<CommandState>,
    groups: Vec<Group>,
    scroll: ScrollHandle,
    ink: Ink,
}

impl StudyApp {
    pub(in crate::ui) fn show_tools(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.busy() || w.has_active_dialog(cx) {
            return;
        }
        let input = cx.new(|cx| CommandState::new(w, cx));
        let host = cx.weak_entity();
        let source = Source::capture(self, w, cx);
        let launcher = cx.new(|_| Launcher {
            host,
            lang: self.prefs.lang,
            groups: self.groups(),
            input: input.clone(),
            source,
            error: None,
            scroll: ScrollHandle::new(),
            ink: self.ink(),
        });
        w.open_dialog(cx, move |dialog, _, _| {
            dialog
                .entrance(DialogEntrance::None)
                .width(px(750.))
                .title("全部工具")
                .child(launcher.clone())
        });
        input.update(cx, |input, cx| input.focus(w, cx));
    }
}

impl Launcher {
    fn choose(&self, section: usize, row: usize, w: &mut Window, cx: &mut App) {
        let Some((_, tool)) = self.groups.get(section).and_then(|(_, rows)| rows.get(row)) else {
            return;
        };
        if !w.has_active_dialog(cx) {
            return;
        }
        let _ = self.host.update(cx, |s, cx| {
            if s.prefs.lang != self.lang || s.busy() {
                return;
            }
            w.close_dialog(cx);
            match tool {
                Tool::Go(route) => s.navigate(route.clone(), w, cx),
                Tool::Ask(action) => s.coach(self.lang, action, w, cx),
            }
        });
    }

    fn grid(&self, height: Pixels, cx: &Context<Self>) -> impl IntoElement + use<> {
        let ink = self.ink;
        v_flex()
            .id("tool-grid")
            .w_full()
            .max_h(height)
            .overflow_y_scroll()
            .track_scroll(&self.scroll)
            .vertical_scrollbar(&self.scroll)
            .gap_2()
            .pr_3()
            .py_2()
            .children(
                self.groups
                    .iter()
                    .enumerate()
                    .map(|(section, (title, items))| {
                        let ai = matches!(items.first(), Some((_, Tool::Ask(_))));
                        h_flex()
                            .items_start()
                            .w_full()
                            .flex_shrink_0()
                            .gap_2()
                            .when(ai, |r| r.bg(ink.subtle).rounded_lg())
                            .child(
                                div()
                                    .w(px(92.))
                                    .pl_3()
                                    .pt_2()
                                    .text_sm()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(if ai { ink.active } else { ink.muted })
                                    .child(if ai { "AI 陪练" } else { *title }),
                            )
                            .child(h_flex().flex_1().min_w_0().flex_wrap().gap_1().children(
                                items.iter().enumerate().map(|(row, (label, tool))| {
                                    let (id, icon): (ElementId, _) = match tool {
                                        Tool::Go(Route::Main(panel)) => {
                                            (("tool-panel", *panel as usize).into(), panel.icon())
                                        }
                                        Tool::Go(route) => {
                                            (("tool-quick", row).into(), route.panel().icon())
                                        }
                                        Tool::Ask(_) => {
                                            (("tool-coach", row).into(), Symbol::Sparkles)
                                        }
                                    };
                                    Button::new(id)
                                        .ghost()
                                        .tab_stop(true)
                                        .w(px(139.))
                                        .h(px(36.))
                                        .accessibility_label(*label)
                                        .child(
                                            h_flex()
                                                .flex_1()
                                                .gap_2()
                                                .text_sm()
                                                .child(
                                                    Icon::new(icon).small().text_color(ink.active),
                                                )
                                                .child(*label),
                                        )
                                        .on_click(cx.listener(move |s, _, w, cx| {
                                            s.choose(section, row, w, cx)
                                        }))
                                }),
                            ))
                    }),
            )
    }
}

mod question;
use question::Source;

impl Render for Launcher {
    fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let height = (w.viewport_size().height - px(190.)).clamp(px(180.), px(520.));
        let browsing = self.input.read(cx).query(cx).trim().is_empty();
        let menu = cx.weak_entity();
        let select = menu.clone();
        let mut command = Command::new(&self.input)
            .bordered(false)
            .placeholder("搜工具，或写下想问导师的问题…")
            .aria_label("搜索全部工具或向导师提问")
            .highlight_matches(true)
            .max_h(height)
            .on_query(move |query, _, cx| {
                let _ = menu.update(cx, |s, cx| {
                    if s.error.take().is_some() || browsing != query.trim().is_empty() {
                        cx.notify();
                    }
                });
            })
            .on_confirm(move |index, w, cx| {
                let _ = select.update(cx, |s, cx| s.choose(index.section, index.row, w, cx));
            });
        if browsing {
            let menu = cx.weak_entity();
            command = command.empty(move |_, _, cx| {
                menu.update(cx, |s, cx| s.grid(height - px(12.), cx).into_any_element())
                    .unwrap_or_else(|_| div().into_any_element())
            });
        } else {
            command = command.empty(|_, _, _| {
                div()
                    .p_4()
                    .text_sm()
                    .child("可以直接提问，或换个关键词找工具。")
            });
            for (label, rows) in &self.groups {
                command = command.group(CommandGroup::new().label(*label).items(rows.iter().map(
                    |(title, tool)| {
                        let (icon, terms) = match tool {
                            Tool::Ask(_) => (Symbol::Sparkles, "导师 AI 提问"),
                            Tool::Go(route) => (route.panel().icon(), keywords(route, self.lang)),
                        };
                        CommandItem::new()
                            .label(*title)
                            .icon(icon)
                            .keywords([*label, terms])
                    },
                )));
            }
        }
        v_flex()
            .w_full()
            .gap_2()
            .child(command)
            .when_some(self.error, |v, e| {
                v.child(div().text_sm().text_color(self.ink.danger).child(e))
            })
            .when(!browsing, |v| v.child(self.ask_bar(cx)))
    }
}
