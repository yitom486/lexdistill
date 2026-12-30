use super::*;
use crate::workspace::{Row, RowData};
use gpui_kit::{
    assets::IconName as Symbol,
    component::{Icon, progress::Progress as Bar},
};

impl StudyApp {
    pub(super) fn totals(&self) -> Div {
        let Some(l) = &self.loaded else {
            return div();
        };
        let p = &l.progress.profile;
        let ink = self.ink();
        let stats = [
            (
                "累计复习",
                p.total_cards_reviewed,
                Symbol::Layers,
                ink.active,
            ),
            (
                "累计答题",
                p.total_quizzes_answered,
                Symbol::ListChecks,
                ink.violet,
            ),
            ("最长连续天数", p.max_streak_days, Symbol::Flame, ink.amber),
        ];
        h_flex()
            .gap_3()
            .children(stats.into_iter().map(|(name, n, icon, color)| {
                v_flex()
                    .flex_1()
                    .rounded(px(16.))
                    .p_4()
                    .gap_2()
                    .bg(ink.panel)
                    .border_1()
                    .border_color(ink.line)
                    .child(
                        h_flex()
                            .gap_2()
                            .text_sm()
                            .text_color(ink.muted)
                            .child(Icon::new(icon).small().text_color(color))
                            .child(name),
                    )
                    .child(
                        div()
                            .text_size(px(26.))
                            .font_weight(FontWeight::BOLD)
                            .child(n.to_string()),
                    )
            }))
    }

    pub(super) fn study_row(&self, i: usize, row: &Row, count: usize, cx: &Context<Self>) -> Div {
        let ink = self.ink();
        let panel = self.route.panel();
        let color = match panel {
            Panel::Reading | Panel::Analysis => ink.violet,
            _ => ink.active,
        };
        let progress = match row.data {
            RowData::Step { current, goal } => Some((current, goal)),
            RowData::Skill { correct, attempts } if attempts > 0 => Some((correct, attempts)),
            _ => None,
        };
        let icon = h_flex()
            .size(px(38.))
            .rounded(px(12.))
            .justify_center()
            .flex_shrink_0()
            .text_color(color)
            .bg(color.opacity(0.11))
            .when_else(
                matches!(
                    panel,
                    Panel::Lessons | Panel::Analysis | Panel::Plan | Panel::Reading
                ),
                |r| {
                    r.text_sm()
                        .font_weight(FontWeight::BOLD)
                        .child(format!("{:02}", i + 1))
                },
                |r| r.child(Icon::new(panel.icon())),
            );
        let label = v_flex()
            .flex_1()
            .min_w_0()
            .gap_2()
            .when(!row.title.is_empty(), |v| {
                v.child(
                    div()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(row.title.clone()),
                )
            })
            .when(!row.detail.is_empty(), |v| {
                v.child(
                    div()
                        .text_sm()
                        .line_height(px(23.))
                        .text_color(ink.muted)
                        .child(row.detail.clone()),
                )
            })
            .when_some(progress, |v, (value, total)| {
                v.child(
                    div().w_full().max_w(px(340.)).child(
                        Bar::new(("progress", i))
                            .small()
                            .color(color)
                            .value(100. * value as f32 / total as f32)
                            .accessibility_label(format!("{} {value} / {total}", row.title)),
                    ),
                )
            })
            .when(!row.note.is_empty(), |v| {
                v.child(div().text_xs().text_color(color).child(row.note.clone()))
            });
        h_flex()
            .w_full()
            .min_w_0()
            .p_4()
            .gap_4()
            .bg(ink.panel)
            .rounded(px(16.))
            .border_1()
            .border_color(ink.line)
            .flex_shrink_0()
            .child(icon)
            .child(label)
            .when(!row.actions.is_empty(), |r| {
                r.child(self.entry_actions(i, row, count, cx))
            })
    }
}
