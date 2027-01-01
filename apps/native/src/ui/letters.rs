//! Native chart and answer views. Grading stays on the explicit receipt actions.
use super::*;
use crate::workspace::{List, RowData};

impl StudyApp {
    pub(super) fn letter_chart(&self, list: &List, wide: bool, cx: &Context<Self>) -> Div {
        let ink = self.ink();
        let mut groups = Vec::new();
        for row in &list.rows {
            if let RowData::Glyph(group, _) = row.data
                && !groups.contains(&group)
            {
                groups.push(group);
            }
        }
        let Some(&selected) = groups.get(self.page).or_else(|| groups.first()) else {
            return div().child(list.empty);
        };
        let tabs = h_flex()
            .flex_wrap()
            .gap_2()
            .children(groups.iter().enumerate().map(|(i, &title)| {
                Button::new(("letter-section", i))
                    .small()
                    .label(title)
                    .when_else(title == selected, |b| b.primary(), |b| b.outline())
                    .disabled(self.busy())
                    .on_click(
                        cx.listener(move |s, _, _, cx| s.select_page(catalog::Scope::All, i, cx)),
                    )
            }));
        let mut body = v_flex().w_full().flex_shrink_0().gap_3().child(tabs).child(
            div()
                .text_sm()
                .text_color(ink.muted)
                .child(list.description.clone()),
        );
        let mut index = 0;
        for line in list.rows.chunk_by(|a, b| {
            a.note == b.note
                && matches!((&a.data,&b.data),(RowData::Glyph(a,_),RowData::Glyph(b,_)) if a==b)
        }) {
            let start = index;
            index += line.len();
            if !matches!(line[0].data,RowData::Glyph(group,_) if group==selected) {
                continue;
            }
            // Only leave gaps for missing vowel columns when the whole row fits.
            let mut slots = Vec::new();
            for (i, row) in line.iter().enumerate() {
                if wide
                    && let RowData::Glyph(_, Some(col)) = row.data
                    && col > slots.len()
                {
                    slots.resize(col, None);
                }
                slots.push(Some((i, row)));
            }
            let align = wide && self.prefs.lang == Language::Ja && slots.len() <= 5;
            if align {
                slots.resize(5, None);
            }
            let cells = slots.into_iter().map(|slot| {
                let cell = h_flex().when(align, |c| c.flex_1().min_w_0());
                let Some((i, row)) = slot else {
                    return cell;
                };
                let mut cell = cell
                    .gap_1()
                    .p_1()
                    .bg(ink.panel)
                    .rounded_lg()
                    .border_1()
                    .border_color(ink.line);
                for (j, (label, action)) in row.actions.iter().enumerate() {
                    let glyph = if j == 0 { &row.title } else { &row.detail };
                    let action = action.clone();
                    cell = cell.child(
                        Button::new(("row", start + i + j * list.rows.len()))
                            .ghost()
                            .h(px(42.))
                            .small()
                            .compact()
                            .when_else(align, |b| b.flex_1().min_w_0(), |b| b.min_w(px(56.)))
                            .when(j == 1, |b| b.bg(ink.subtle).text_color(ink.active))
                            .child(div().text_xl().child(glyph.clone()))
                            .accessibility_label(format!("{label} {glyph}"))
                            .tooltip(*label)
                            .disabled(self.busy())
                            .on_click(cx.listener(move |s, _, _, cx| s.act(action.clone(), cx))),
                    );
                }
                cell
            });
            body = body.child(
                h_flex()
                    .items_start()
                    .flex_wrap()
                    .gap_2()
                    .child(
                        div()
                            .w(px(72.))
                            .pt_3()
                            .text_sm()
                            .text_color(ink.muted)
                            .child(line[0].note.clone()),
                    )
                    .child(
                        h_flex()
                            .min_w(px(100.))
                            .flex_1()
                            .when(!align, |r| r.flex_wrap())
                            .gap_2()
                            .children(cells),
                    ),
            );
        }
        body
    }

    pub(super) fn letter_answer(&self, list: &List, cx: &Context<Self>) -> Div {
        if let Some(form) = self.voice_form(cx) {
            return form;
        }
        let ink = self.ink();
        let Some((head, details)) = list.rows.split_first() else {
            return div().child(list.empty);
        };
        let hero = v_flex()
            .items_center()
            .rounded_xl()
            .bg(ink.subtle)
            .p_5()
            .gap_2()
            .child(
                div()
                    .text_size(px(62.))
                    .line_height(px(80.))
                    .text_color(ink.active)
                    .child(head.title.clone()),
            )
            .child(
                div()
                    .text_xl()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(head.detail.clone()),
            )
            .child(self.voice_actions(cx))
            .children(self.voice_message());
        let notes = v_flex()
            .rounded_xl()
            .bg(ink.panel)
            .border_1()
            .border_color(ink.line)
            .px_4()
            .children(details.iter().enumerate().map(|(i, row)| {
                h_flex()
                    .py_3()
                    .items_start()
                    .gap_3()
                    .when(i > 0, |r| r.border_t_1().border_color(ink.line))
                    .child(
                        div()
                            .w(px(72.))
                            .text_sm()
                            .line_height(px(24.))
                            .text_color(ink.active)
                            .child(row.title.clone()),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .line_height(px(24.))
                            .child(row.detail.clone()),
                    )
            }));
        v_flex()
            .w_full()
            .flex_shrink_0()
            .gap_3()
            .child(hero)
            .when(!details.is_empty(), |v| v.child(notes))
            .child(
                div()
                    .text_sm()
                    .text_color(ink.muted)
                    .child(list.description.clone()),
            )
            .child(
                h_flex().gap_2().flex_wrap().children(
                    head.actions
                        .iter()
                        .cloned()
                        .enumerate()
                        .map(|(i, (label, action))| {
                            Button::new(("row", i))
                                .label(label)
                                .disabled(self.busy())
                                .when_else(i == 0, |b| b.primary(), |b| b.outline())
                                .on_click(cx.listener(move |s, _, _, cx| s.act(action.clone(), cx)))
                        }),
                ),
            )
    }
}
