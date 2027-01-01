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

    fn coach_button(&self, action: tools::Coach, cx: &Context<Self>) -> Button {
        let (id, label) = action.label();
        let lang = self.prefs.lang;
        Button::new(id)
            .label(label)
            .disabled(self.busy())
            .tooltip("先写入导师草稿，由你确认发送")
            .on_click(cx.listener(move |s, _, w, cx| s.coach(lang, &action, w, cx)))
    }

    pub(super) fn action_strip(&self, cx: &Context<Self>) -> Option<Div> {
        let actions = self.coaching();
        if actions.is_empty() {
            return None;
        }
        let ink = self.ink();
        Some(
            h_flex()
                .flex_shrink_0()
                .w_full()
                .gap_2()
                .px_1()
                .text_sm()
                .child(Icon::new(Symbol::Sparkles).text_color(ink.active))
                .child(
                    div()
                        .text_color(ink.active)
                        .font_weight(FontWeight::SEMIBOLD)
                        .mr_2()
                        .child("AI 陪练"),
                )
                .children(
                    actions
                        .into_iter()
                        .map(|action| self.coach_button(action, cx).outline()),
                )
                .child(div().flex_1())
                .when_some(self.alphabet_title(), |r, label| {
                    r.child(
                        Button::new("alphabet")
                            .ghost()
                            .label(label)
                            .icon(Symbol::GraduationCap)
                            .disabled(self.writing())
                            .on_click(
                                cx.listener(|s, _, w, cx| s.navigate(Route::Alphabet, w, cx)),
                            ),
                    )
                })
                .child(
                    Button::new("plan-shortcut")
                        .ghost()
                        .label("今日计划")
                        .icon(Symbol::CalendarCheck)
                        .disabled(self.writing())
                        .on_click(
                            cx.listener(|s, _, w, cx| s.navigate(Route::Main(Panel::Plan), w, cx)),
                        ),
                ),
        )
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
            .child({
                let actions = self.coaching();

                let section = panel().p_3().child(
                    h_flex()
                        .px_2()
                        .py_2()
                        .gap_2()
                        .font_weight(FontWeight::SEMIBOLD)
                        .when(!actions.is_empty(), |r| {
                            r.child(Icon::new(Symbol::Sparkles).text_color(ink.active))
                        })
                        .child(if actions.is_empty() {
                            "相关工具"
                        } else {
                            "AI 陪练"
                        }),
                );
                if actions.is_empty() {
                    let related = match self.route.panel() {
                        Panel::Review => [Panel::Words, Panel::Practice, Panel::Skills],
                        Panel::Dictionary
                        | Panel::Words
                        | Panel::Vocabulary
                        | Panel::Lookups
                        | Panel::Drafts
                        | Panel::Terms => [Panel::Vocabulary, Panel::Drafts, Panel::Lookups],
                        Panel::Books | Panel::Reading | Panel::Lessons => {
                            [Panel::Books, Panel::Lessons, Panel::Terms]
                        }
                        Panel::Practice
                        | Panel::Mistakes
                        | Panel::Questions
                        | Panel::Plans
                        | Panel::Assessments
                        | Panel::Generation
                        | Panel::Records => [Panel::Plans, Panel::Mistakes, Panel::Assessments],
                        _ => [Panel::Skills, Panel::Analysis, Panel::History],
                    };
                    section.children(
                        related
                            .into_iter()
                            .filter(|p| *p != self.route.panel())
                            .map(|p| self.shortcut(p, cx)),
                    )
                } else {
                    section
                        .gap_1()
                        .children(actions.into_iter().map(|a| {
                            self.coach_button(a, cx)
                                .ghost()
                                .w_full()
                                .h(px(38.))
                                .justify_start()
                                .icon(Symbol::ArrowRight)
                        }))
                        .child(
                            div()
                                .p_2()
                                .text_xs()
                                .text_color(ink.muted)
                                .child("先写入草稿，由你确认发送"),
                        )
                }
            })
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
