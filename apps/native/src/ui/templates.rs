use super::*;
use crate::plan::{
    Block,
    templates::{DAYS, Draft, Edit, KINDS, Schedule},
};
use gpui_kit::component::input::{Input, InputState};

pub(super) struct Form {
    name: Entity<InputState>,
    draft: Draft,
}

impl Form {
    pub fn new(draft: &Draft, w: &mut Window, cx: &mut Context<StudyApp>) -> Self {
        let name = cx.new(|cx| {
            InputState::new(w, cx)
                .placeholder("例如  周末阅读")
                .default_value(draft.body.name.clone())
        });
        Self {
            name,
            draft: draft.clone(),
        }
    }
}

impl StudyApp {
    fn update_template(&mut self, cx: &mut Context<Self>, edit: impl FnOnce(&mut Draft)) {
        if !self.busy()
            && let Some(form) = &mut self.template
        {
            edit(&mut form.draft);
            self.error = None;
            cx.notify();
        }
    }
    fn save_template(&mut self, cx: &mut Context<Self>) {
        let Some(f) = &self.template else { return };
        let mut draft = f.draft.clone();
        draft.body.name = f.name.read(cx).value().to_string();
        self.save(Write::Row(Edit::save(draft)), cx)
    }
    pub(super) fn template_toolbar(&self, cx: &Context<Self>) -> Div {
        h_flex()
            .gap_2()
            .child(
                Button::new("template-new")
                    .small()
                    .primary()
                    .label("新建模板")
                    .disabled(self.busy())
                    .on_click(cx.listener(|s, _, _, cx| s.open(Route::Template(None), cx))),
            )
            .when(self.route != Route::Templates, |r| {
                r.child(
                    Button::new("templates")
                        .small()
                        .outline()
                        .label("管理模板")
                        .disabled(self.busy())
                        .on_click(cx.listener(|s, _, _, cx| s.open(Route::Templates, cx))),
                )
            })
    }

    pub(super) fn template_editor(&self, cx: &Context<Self>) -> Div {
        let Some(f) = &self.template else {
            return div();
        };
        let t = &f.draft.body;
        let ink = self.ink();
        let daily = matches!(t.schedule, Schedule::Daily);
        let mut schedule = h_flex()
            .gap_2()
            .flex_wrap()
            .child(
                Button::new("daily")
                    .small()
                    .label("每日")
                    .disabled(self.busy())
                    .when_else(daily, |b| b.primary(), |b| b.outline())
                    .on_click(cx.listener(|s, _, _, cx| {
                        s.update_template(cx, |d| d.body.schedule = Schedule::Daily)
                    })),
            )
            .child(
                Button::new("weekly")
                    .small()
                    .label("指定星期")
                    .disabled(self.busy())
                    .when_else(!daily, |b| b.primary(), |b| b.outline())
                    .on_click(cx.listener(|s, _, _, cx| {
                        s.update_template(cx, |d| {
                            if matches!(d.body.schedule, Schedule::Daily) {
                                d.body.schedule = Schedule::Weekly { weekdays: vec![] };
                            }
                        })
                    })),
            );
        if let Schedule::Weekly { weekdays } = &t.schedule {
            for day in [1, 2, 3, 4, 5, 6, 0] {
                schedule = schedule.child(
                    Button::new(("weekday", day))
                        .small()
                        .label(DAYS[day])
                        .disabled(self.busy())
                        .when_else(weekdays.contains(&day), |b| b.primary(), |b| b.ghost())
                        .on_click(cx.listener(move |s, _, _, cx| {
                            s.update_template(cx, |d| {
                                if let Schedule::Weekly { weekdays } = &mut d.body.schedule {
                                    if let Some(i) = weekdays.iter().position(|v| *v == day) {
                                        weekdays.remove(i);
                                    } else {
                                        weekdays.push(day);
                                        weekdays.sort_unstable();
                                    }
                                }
                            })
                        })),
                );
            }
        }
        let n = t.blocks.len();
        let count: usize = t.blocks.iter().map(|b| b.count).sum();
        v_flex()
            .w_full()
            .gap_3()
            .child(
                h_flex()
                    .gap_3()
                    .flex_wrap()
                    .child(
                        div()
                            .flex_1()
                            .min_w(px(146.))
                            .id("template-name")
                            .test_support()
                            .child(
                                Input::new(&f.name)
                                    .aria_label("模板名称")
                                    .disabled(self.busy()),
                            ),
                    )
                    .child(
                        Button::new("template-enabled")
                            .small()
                            .label(if t.enabled { "已启用" } else { "已停用" })
                            .when_else(t.enabled, |b| b.primary(), |b| b.outline())
                            .disabled(self.busy())
                            .on_click(cx.listener(|s, _, _, cx| {
                                s.update_template(cx, |d| d.body.enabled = !d.body.enabled)
                            })),
                    ),
            )
            .child(schedule)
            .child(div().text_sm().text_color(ink.muted).child(
                "排程按 UTC 学习日显示在今日计划中。练习由你手动开始，主观题使用本地规则批改。",
            ))
            .child(
                h_flex()
                    .gap_2()
                    .flex_wrap()
                    .child(
                        div()
                            .flex_1()
                            .text_sm()
                            .child(format!("{n} / 8 组   ·   共 {count} 题")),
                    )
                    .child(
                        Button::new("template-save")
                            .primary()
                            .small()
                            .label("保存模板")
                            .disabled(self.busy())
                            .on_click(cx.listener(|s, _, _, cx| s.save_template(cx))),
                    ),
            )
            .children(
                t.blocks
                    .iter()
                    .enumerate()
                    .map(|(i, b)| self.template_block(i, n, b, cx)),
            )
            .child(
                h_flex()
                    .gap_2()
                    .flex_wrap()
                    .children(KINDS.into_iter().enumerate().map(|(i, (kind, label))| {
                        Button::new(("add-block", i))
                            .small()
                            .outline()
                            .label(format!("＋ {label}"))
                            .disabled(self.busy() || n >= 8)
                            .on_click(cx.listener(move |s, _, _, cx| {
                                s.update_template(cx, |d| d.body.blocks.push(Block::new(kind)))
                            }))
                    })),
            )
    }

    fn template_block(&self, i: usize, n: usize, b: &Block, cx: &Context<Self>) -> Div {
        let ink = self.ink();
        let label = format!("{}. {}", i + 1, b.label());
        let mut buttons = h_flex().gap_2().flex_wrap();
        for (id, title, disabled) in [
            ("earlier", "上移", i == 0),
            ("later", "下移", i + 1 == n),
            ("remove", "移除", n == 1),
        ] {
            buttons = buttons.child(
                Button::new((id, i))
                    .small()
                    .ghost()
                    .label(title)
                    .accessibility_label(format!("{title}第 {} 组", i + 1))
                    .disabled(self.busy() || disabled)
                    .on_click(cx.listener(move |s, _, _, cx| {
                        s.update_template(cx, |d| {
                            let blocks = &mut d.body.blocks;
                            match id {
                                "earlier" => blocks.swap(i, i - 1),
                                "later" => blocks.swap(i, i + 1),
                                _ => {
                                    blocks.remove(i);
                                }
                            }
                        })
                    })),
            );
        }
        let step = |more: bool| {
            Button::new((if more { "more" } else { "less" }, i))
                .small()
                .outline()
                .label(if more { "＋" } else { "−" })
                .accessibility_label(format!(
                    "第 {} 组{}题量",
                    i + 1,
                    if more { "增加" } else { "减少" }
                ))
                .disabled(
                    self.busy()
                        || if more {
                            b.count >= b.limit()
                        } else {
                            b.count <= 1
                        },
                )
                .on_click(cx.listener(move |s, _, _, cx| {
                    s.update_template(cx, |d| {
                        let block = &mut d.body.blocks[i];
                        if more {
                            block.count = (block.count + 1).min(block.limit());
                        } else {
                            block.count = block.count.saturating_sub(1).max(1);
                        }
                    })
                }))
        };
        v_flex()
            .rounded_xl()
            .p_4()
            .gap_2()
            .border_1()
            .border_color(ink.line)
            .bg(ink.panel)
            .child(
                h_flex()
                    .gap_3()
                    .flex_wrap()
                    .child(
                        div()
                            .flex_1()
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(label),
                    )
                    .child(buttons),
            )
            .child(
                h_flex()
                    .gap_2()
                    .flex_wrap()
                    .child(step(false))
                    .child(format!("{} 题", b.count))
                    .child(step(true))
                    .child(div().ml_3().text_sm().text_color(ink.muted).child("难度"))
                    .children((0..=5).map(|tier| {
                        let value = (tier > 0).then_some(tier);
                        Button::new(("difficulty", i * 6 + tier))
                            .small()
                            .label(if tier == 0 {
                                "自动".into()
                            } else {
                                tier.to_string()
                            })
                            .when_else(b.difficulty == value, |b| b.primary(), |b| b.ghost())
                            .disabled(self.busy())
                            .on_click(cx.listener(move |s, _, _, cx| {
                                s.update_template(cx, |d| d.body.blocks[i].difficulty = value)
                            }))
                    })),
            )
    }
}
