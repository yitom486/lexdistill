use super::*;
use crate::assessment::syllabus::{Slot, Spec};
use gpui_kit::component::input::{Input, InputState};
use std::sync::Arc;

type Field = Entity<InputState>;
fn field(value: &str, hint: &'static str, w: &mut Window, cx: &mut Context<StudyApp>) -> Field {
    cx.new(|cx| {
        InputState::new(w, cx)
            .placeholder(hint)
            .default_value(value.to_owned())
    })
}
fn value(input: &Field, cx: &App) -> String {
    input.read(cx).value().trim().to_owned()
}

struct Line {
    choice: bool,
    skill: Field,
    level: Field,
    count: Field,
    points: Field,
}
impl Line {
    fn new(slot: &Slot, w: &mut Window, cx: &mut Context<StudyApp>) -> Self {
        Self {
            choice: slot.kind == "choice",
            skill: field(&slot.skill_id, "考点 ID", w, cx),
            level: field(slot.level.as_deref().unwrap_or(""), "不限", w, cx),
            count: field(&slot.count.to_string(), "题量", w, cx),
            points: field(&slot.points.to_string(), "分值", w, cx),
        }
    }
    fn read(&self, cx: &App) -> Result<Slot, String> {
        let level = value(&self.level, cx);
        Ok(Slot {
            skill_id: value(&self.skill, cx),
            level: (!level.is_empty()).then_some(level),
            count: value(&self.count, cx)
                .parse()
                .map_err(|_| "题量请填写正整数。")?,
            points: value(&self.points, cx)
                .parse()
                .map_err(|_| "每题分值请填写正整数。")?,
            kind: if self.choice { "choice" } else { "fill" }.into(),
        })
    }
}

pub(super) struct Form {
    title: Field,
    version: Field,
    source: Field,
    unopened: bool,
    lines: Vec<Line>,
}

impl Form {
    pub fn new(
        spec: Option<&Spec>,
        options: &[Slot],
        w: &mut Window,
        cx: &mut Context<StudyApp>,
    ) -> Self {
        let lines = match spec {
            Some(s) => s.rows.iter().map(|slot| Line::new(slot, w, cx)).collect(),
            None => vec![Line::new(options.first().unwrap_or(&Slot::blank()), w, cx)],
        };
        Self {
            title: field(spec.map_or("自选大纲", |s| &s.title), "大纲名称", w, cx),
            version: field(spec.map_or("1", |s| &s.version), "版本", w, cx),
            source: field(spec.map_or("个人编排", |s| &s.source), "来源", w, cx),
            unopened: spec.is_none_or(|s| s.materials == "unopened"),
            lines,
        }
    }
    fn read(&self, lang: Language, cx: &App) -> Result<Spec, String> {
        let spec = Spec {
            language: lang,
            title: value(&self.title, cx),
            version: value(&self.version, cx),
            source: value(&self.source, cx),
            materials: if self.unopened { "unopened" } else { "any" }.into(),
            rows: self
                .lines
                .iter()
                .map(|l| l.read(cx))
                .collect::<Result<_, _>>()?,
        };
        spec.validate(lang)?;
        Ok(spec)
    }
}

impl StudyApp {
    fn preview_syllabus(&mut self, cx: &mut Context<Self>) {
        if self.busy() {
            return;
        }
        let Some(f) = &self.syllabus else { return };
        match f.read(self.prefs.lang, cx) {
            Ok(spec) => self.open(Route::Coverage(Arc::new(spec)), cx),
            Err(e) => {
                self.error = Some(e);
                cx.notify();
            }
        }
    }
    fn add_slot(&mut self, slot: &Slot, w: &mut Window, cx: &mut Context<Self>) {
        if !self.busy()
            && let Some(f) = &mut self.syllabus
            && f.lines.len() < 20
        {
            f.lines.push(Line::new(slot, w, cx));
            self.error = None;
            cx.notify();
        }
    }

    pub(super) fn syllabus_editor(&self, options: &[Slot], cx: &Context<Self>) -> Div {
        let Some(f) = &self.syllabus else {
            return div();
        };
        let ink = self.ink();
        let busy = self.busy();
        let full = busy || f.lines.len() >= 20;
        let cell = |name: &'static str, input: &Field, width: f32| {
            v_flex()
                .gap_1()
                .flex_1()
                .min_w(px(width))
                .child(div().text_xs().text_color(ink.muted).child(name))
                .child(Input::new(input).aria_label(name).disabled(busy))
        };
        let mut body = v_flex()
            .gap_3()
            .w_full()
            .child(
                h_flex()
                    .gap_2()
                    .flex_wrap()
                    .child(cell("大纲名称", &f.title, 155.))
                    .child(cell("版本", &f.version, 72.))
                    .child(cell("来源", &f.source, 134.)),
            )
            .child(
                h_flex()
                    .gap_2()
                    .flex_wrap()
                    .children(
                        [(true, "未用材料"), (false, "全部材料")]
                            .into_iter()
                            .enumerate()
                            .map(|(i, (fresh, label))| {
                                Button::new(("materials", i))
                                    .label(label)
                                    .small()
                                    .disabled(busy)
                                    .when_else(
                                        f.unopened == fresh,
                                        |b| b.primary(),
                                        |b| b.outline(),
                                    )
                                    .on_click(cx.listener(move |s, _, _, cx| {
                                        if let Some(f) = &mut s.syllabus {
                                            f.unopened = fresh;
                                            cx.notify();
                                        }
                                    }))
                            }),
                    )
                    .child(div().flex_1())
                    .child(
                        Button::new("preview-syllabus")
                            .primary()
                            .small()
                            .label("预览匹配")
                            .disabled(busy)
                            .on_click(cx.listener(|s, _, _, cx| s.preview_syllabus(cx))),
                    ),
            )
            .child(div().text_sm().text_color(ink.muted).child(format!(
                "考点 ID 示例为 {}reading.detail。每份试卷最多 50 题，同一材料只用一次。",
                crate::assessment::syllabus::skill_prefix(self.prefs.lang)
            )));
        for (i, line) in f.lines.iter().enumerate() {
            let toggles = [("选择题", true), ("填空题", false)];
            body = body.child(
                v_flex()
                    .gap_2()
                    .p_4()
                    .rounded_xl()
                    .border_1()
                    .border_color(ink.line)
                    .bg(ink.panel)
                    .child(
                        h_flex()
                            .gap_2()
                            .flex_wrap()
                            .child(format!("第 {} 项", i + 1))
                            .children(toggles.into_iter().enumerate().map(
                                |(j, (label, choice))| {
                                    Button::new(("syllabus-type", i * 2 + j))
                                        .small()
                                        .label(label)
                                        .when_else(
                                            line.choice == choice,
                                            |b| b.primary(),
                                            |b| b.ghost(),
                                        )
                                        .disabled(busy)
                                        .on_click(cx.listener(move |s, _, _, cx| {
                                            if let Some(f) = &mut s.syllabus
                                                && let Some(l) = f.lines.get_mut(i)
                                            {
                                                l.choice = choice;
                                                cx.notify();
                                            }
                                        }))
                                },
                            ))
                            .child(div().flex_1())
                            .child(
                                Button::new(("drop-slot", i))
                                    .small()
                                    .ghost()
                                    .label("移除")
                                    .disabled(busy || f.lines.len() == 1)
                                    .on_click(cx.listener(move |s, _, _, cx| {
                                        if let Some(f) = &mut s.syllabus
                                            && i < f.lines.len()
                                            && f.lines.len() > 1
                                        {
                                            f.lines.remove(i);
                                            cx.notify();
                                        }
                                    })),
                            ),
                    )
                    .child(
                        h_flex()
                            .gap_2()
                            .flex_wrap()
                            .child(cell("考点 ID", &line.skill, 180.))
                            .child(cell("等级（可选）", &line.level, 100.))
                            .child(cell("题量", &line.count, 66.))
                            .child(cell("每题分值", &line.points, 78.)),
                    ),
            );
        }
        body.child(
            h_flex()
                .gap_2()
                .flex_wrap()
                .child(
                    Button::new("add-slot")
                        .small()
                        .outline()
                        .label("＋ 自定义要求")
                        .disabled(full)
                        .on_click(cx.listener(|s, _, w, cx| s.add_slot(&Slot::blank(), w, cx))),
                )
                .children(options.iter().take(12).enumerate().map(|(i, slot)| {
                    let preset = slot.clone();
                    Button::new(("preset", i))
                        .small()
                        .outline()
                        .label(format!("＋ {}", slot.label()))
                        .disabled(full)
                        .on_click(cx.listener(move |s, _, w, cx| s.add_slot(&preset, w, cx)))
                })),
        )
    }
}
