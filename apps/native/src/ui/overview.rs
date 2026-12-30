use super::*;
use crate::profile::Progress;
use gpui_kit::{
    assets::IconName as Symbol,
    component::{Icon, progress::ProgressCircle},
};

impl StudyApp {
    fn shortcut(&self, panel: Panel, cx: &Context<Self>) -> Button {
        let ink = self.ink();
        Button::new(("shortcut", panel as usize))
            .ghost()
            .w_full()
            .h(px(42.))
            .accessibility_label(panel.title())
            .child(
                h_flex()
                    .w(px(180.))
                    .gap_3()
                    .child(
                        Icon::new(panel.icon())
                            .with_size(px(17.))
                            .text_color(ink.active),
                    )
                    .child(div().flex_1().text_sm().child(panel.title()))
                    .child(
                        Icon::new(Symbol::ChevronRight)
                            .small()
                            .text_color(ink.muted),
                    ),
            )
            .disabled(self.writing())
            .on_click(cx.listener(move |s, _, _, cx| s.open(Route::Main(panel), cx)))
    }

    pub(super) fn overview(&self, p: &Progress, cx: &Context<Self>) -> Div {
        let ink = self.ink();
        let d = &p.daily_task;
        let section = |label: &'static str, n: u32, goal: u32, icon: Symbol, color: Hsla| {
            h_flex()
                .gap_4()
                .child(
                    ProgressCircle::new(label)
                        .accessibility_label(format!("{label} {n} / {goal}"))
                        .size(px(52.))
                        .color(color)
                        .value(100. * n as f32 / goal.max(1) as f32)
                        .child(Icon::new(icon).text_color(color)),
                )
                .child(
                    v_flex()
                        .gap_1()
                        .child(div().text_sm().text_color(ink.muted).child(label))
                        .child(
                            h_flex()
                                .gap_2()
                                .child(
                                    div()
                                        .text_xl()
                                        .font_weight(FontWeight::BOLD)
                                        .child(n.to_string()),
                                )
                                .child(
                                    div()
                                        .text_sm()
                                        .text_color(ink.muted)
                                        .child(format!("/  {goal}")),
                                ),
                        ),
                )
        };
        let panel = || {
            v_flex()
                .rounded(px(18.))
                .bg(ink.panel)
                .border_1()
                .border_color(ink.line)
        };
        v_flex()
            .w(px(238.))
            .flex_shrink_0()
            .gap_5()
            .child(
                panel()
                    .p_5()
                    .gap_5()
                    .child(
                        h_flex()
                            .gap_2()
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(Icon::new(Symbol::Target).text_color(ink.active))
                            .child("今日进度"),
                    )
                    .child(section(
                        "复习卡片",
                        d.cards_reviewed_count,
                        d.daily_goal_cards,
                        Symbol::Layers,
                        ink.active,
                    ))
                    .child(section(
                        "练习答题",
                        d.quizzes_count,
                        d.daily_goal_quizzes,
                        Symbol::ListChecks,
                        ink.violet,
                    ))
                    .child(
                        h_flex()
                            .gap_2()
                            .border_t_1()
                            .border_color(ink.line)
                            .pt_4()
                            .text_sm()
                            .child(Icon::new(Symbol::Flame).text_color(ink.amber))
                            .child(div().flex_1().child("连续学习"))
                            .child(
                                div()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .child(format!("{} 天", d.streak_days)),
                            ),
                    )
                    .child(
                        Button::new("plan-shortcut")
                            .outline()
                            .h(px(36.))
                            .label("查看今日计划")
                            .disabled(self.writing())
                            .on_click(
                                cx.listener(|s, _, _, cx| s.open(Route::Main(Panel::Plan), cx)),
                            ),
                    ),
            )
            .child(
                panel()
                    .p_3()
                    .child(
                        div()
                            .px_2()
                            .py_2()
                            .font_weight(FontWeight::SEMIBOLD)
                            .child("常用工具"),
                    )
                    .children(
                        [Panel::Dictionary, Panel::Mistakes, Panel::Skills]
                            .into_iter()
                            .map(|p| self.shortcut(p, cx)),
                    ),
            )
            .child(
                v_flex()
                    .gap_1()
                    .px_2()
                    .text_xs()
                    .text_color(ink.muted)
                    .child(format!("累计复习 {} 张", p.profile.total_cards_reviewed))
                    .child(format!("{}  UTC", d.activity_date)),
            )
    }
}
