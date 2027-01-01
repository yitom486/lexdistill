use super::*;
use gpui_kit::base::TextSelection;

// GPUI clears the text selection on opening a modal. Capture only an
// explicitly highlighted excerpt. Never substitute the full body for it.
pub(super) struct Source {
    action: Coach,
    excerpt: Option<String>,
    label: &'static str,
    preview: String,
}

impl Source {
    pub(super) fn capture(app: &StudyApp, w: &mut Window, cx: &mut App) -> Option<Self> {
        let action = app.coaching().pop()?;
        let (mut label, body) = action.source(app)?;
        let excerpt = if matches!(action, Coach::Discuss(_))
            && app.passage_selection.as_ref().is_some_and(|s| s.active(cx))
        {
            let selected = TextSelection::selected_text(w, cx);
            let part = selected.trim();
            if part.is_empty() || !body.contains(part) {
                return None;
            }
            label = "选段";
            Some(part.to_owned())
        } else {
            None
        };
        let text = excerpt.as_deref().unwrap_or(body);
        let mut preview: String = text.chars().take(32).collect();
        if preview.len() < text.len() {
            preview.push('…')
        }
        Some(Self {
            action,
            excerpt,
            label,
            preview: preview.replace(['\r', '\n'], " "),
        })
    }

    fn resolve(&self, app: &StudyApp) -> Option<String> {
        let (_, source) = self.action.source(app)?;
        match &self.excerpt {
            Some(part) => source.contains(part).then(|| part.clone()),
            None => Some(source.to_string()),
        }
    }
}

impl Launcher {
    fn ask(&mut self, include: bool, w: &mut Window, cx: &mut Context<Self>) {
        let query = self.input.read(cx).query(cx);
        if !w.has_active_dialog(cx) || query.trim().is_empty() {
            return;
        }
        let result = self.host.update(cx, |s, cx| {
            if s.prefs.lang != self.lang || s.busy() {
                return Err("学习内容已变化，请重新打开工具面板。");
            }
            let text;
            let source = if include {
                let reference = self.source.as_ref().ok_or("请重新选择内容。")?;
                text = reference.resolve(s).ok_or("引用内容已变化，请重新选择。")?;
                Some((reference.label, text.as_str()))
            } else {
                None
            };
            s.ask_from_tools(self.lang, tutor::Draft::Ask(query.trim(), source), w, cx)
        });
        if let Ok(Err(e)) = result {
            self.error = Some(e);
            cx.notify();
        }
    }

    pub(super) fn ask_bar(&self, cx: &Context<Self>) -> Div {
        let ink = self.ink;
        h_flex()
            .gap_2()
            .pt_3()
            .border_t_1()
            .border_color(ink.line)
            .child(Icon::new(Symbol::Sparkles).small().text_color(ink.active))
            .child(
                v_flex()
                    .gap_1()
                    .min_w_0()
                    .flex_1()
                    .child(
                        div()
                            .text_sm()
                            .text_color(ink.active)
                            .child("交给导师 · 先写入草稿"),
                    )
                    .when_some(self.source.as_ref(), |r, source| {
                        r.child(
                            div()
                                .truncate()
                                .text_xs()
                                .text_color(ink.muted)
                                .child(format!("可引用的{} · {}", source.label, source.preview)),
                        )
                    }),
            )
            .child(
                Button::new("ask-plain")
                    .outline()
                    .label("只问这句话")
                    .tab_stop(true)
                    .on_click(cx.listener(|s, _, w, cx| s.ask(false, w, cx))),
            )
            .when_some(self.source.as_ref(), |r, source| {
                r.child(
                    Button::new("ask-with-source")
                        .primary()
                        .label(format!("带上{}", source.label))
                        .tab_stop(true)
                        .on_click(cx.listener(|s, _, w, cx| s.ask(true, w, cx))),
                )
            })
    }
}
