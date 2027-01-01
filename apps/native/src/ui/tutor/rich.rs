//! The tutor owns the source. These selectable Kit documents are only a view
//! of that source and can be discarded without changing any conversation.
use super::*;
use gpui_kit::component::{
    ActiveTheme,
    text::{MarkdownExtensions, TextView, TextViewState, TextViewStyle},
};

impl Pane {
    // Up to 20 turns in a session. Reattach a snapshot once at a command or
    // panel boundary. LiveAnswer appends just the visible delta between them.
    pub(super) fn sync_documents(&mut self, next: &Snapshot, cx: &mut Context<Self>) {
        let previous = std::mem::take(&mut self.documents);
        self.documents = next
            .turns
            .iter()
            .enumerate()
            .map(|(index, turn)| {
                if Mode::goal(self.lang, &turn.question).is_some() {
                    return cx.new(|cx| TextViewState::markdown("", cx));
                }
                if let Some(doc) = previous.get(index)
                    && self.state.turns.get(index).is_some_and(|t| t.id == turn.id)
                {
                    doc.update(cx, |state, cx| {
                        state.set_motion(Default::default());
                        state.set_text(&turn.answer, cx);
                    });
                    return doc.clone();
                }
                cx.new(|cx| TextViewState::markdown(&turn.answer, cx))
            })
            .collect();
    }
}

pub(super) fn display(doc: &Entity<TextViewState>, cx: &App) -> TextView {
    let c = cx.theme().colors;
    let style = TextViewStyle::default()
        .heading_font_size(|level, base| {
            base + px(match level {
                1 => 6.,
                2 => 4.,
                3 => 2.,
                _ => 0.,
            })
        })
        .paragraph_gap(rems(0.66))
        .inline_code(HighlightStyle {
            color: Some(c.primary),
            background_color: Some(c.accent),
            ..Default::default()
        })
        .code_block(
            StyleRefinement::default()
                .bg(c.muted)
                .border_color(c.border),
        )
        .table_head(
            StyleRefinement::default()
                .bg(c.muted)
                .text_color(c.foreground),
        );
    // A model response cannot grant access to local files, the browser, or
    // remote images. The whole-answer copy action still returns the source.
    TextView::new(doc)
        .scrollable(false)
        .selectable(true)
        .markdown_extensions(MarkdownExtensions::default().raw_html(false))
        .link(|_, _| None)
        .image_source(|_| ImageSource::from("icons/image-off.svg"))
        .style(style)
}
