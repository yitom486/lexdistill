use super::*;
use crate::anki::formats::{self, Preview};
use gpui_kit::component::input::{Input, InputState, Textarea, TextareaState};
use lexdistill_storage::desktop::card_formats::Format;

type Field = Entity<InputState>;
type Area = Entity<TextareaState>;
fn field(text: &str, w: &mut Window, cx: &mut Context<StudyApp>) -> Field {
    cx.new(|cx| InputState::new(w, cx).default_value(text.to_owned()))
}
fn area(text: &str, w: &mut Window, cx: &mut Context<StudyApp>) -> Area {
    cx.new(|cx| {
        TextareaState::new(w, cx)
            .rows(4)
            .default_value(text.to_owned())
    })
}
fn text(f: &Field, cx: &App) -> String {
    f.read(cx).value().trim().to_string()
}

pub(super) struct Editor {
    meta: [Field; 3],
    fields: Vec<(Field, Area)>,
    sides: [Area; 3],
    sample: [Field; 3],
    preview: Option<Preview>,
    copy_id: String,
}

impl Editor {
    fn new(f: &Format, lang: Language, w: &mut Window, cx: &mut Context<StudyApp>) -> Self {
        let sample = match lang {
            Language::En => ["water", "ˈwɔːtər", "水"],
            Language::Ja => ["水", "みず", "水"],
            Language::Ko => ["물", "mul", "水"],
        };
        Self {
            meta: [
                f.name.as_str(),
                f.deck_name.as_deref().unwrap_or("LexDistill"),
                f.model_name.as_deref().unwrap_or("LexDistill Basic"),
            ]
            .map(|v| field(v, w, cx)),
            fields: f
                .fields
                .iter()
                .map(|(k, v)| (field(k, w, cx), area(v, w, cx)))
                .collect(),
            sides: [&f.front_template, &f.back_template, &f.css].map(|v| area(v, w, cx)),
            sample: sample.map(|v| field(v, w, cx)),
            preview: None,
            copy_id: format!("custom-{}", workspace::new_id()),
        }
    }
    fn read(&self, original: &Format, cx: &App) -> Result<Format, String> {
        let mut f = original.clone();
        let [name, deck, model] = self.meta.each_ref().map(|v| text(v, cx));
        if deck.is_empty() || model.is_empty() {
            return Err("请填写牌组名称和笔记类型。".into());
        }
        f.name = name;
        f.deck_name = Some(deck);
        f.model_name = Some(model);
        f.fields.clear();
        for (k, v) in &self.fields {
            let name = text(k, cx);
            if name.is_empty()
                || f.fields
                    .insert(name, v.read(cx).value().to_string())
                    .is_some()
            {
                return Err("字段名不能为空或重复。".into());
            }
        }
        [f.front_template, f.back_template, f.css] = self
            .sides
            .each_ref()
            .map(|v| v.read(cx).value().to_string());
        Ok(f)
    }
}
enum Intent {
    Preview,
    Save,
    Copy,
}
impl StudyApp {
    pub(super) fn prepare_format(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.format.is_none()
            && let Some(Content::Format(f)) = self.content()
        {
            self.format = Some(Editor::new(f, self.prefs.lang, w, cx));
        }
    }
    fn apply_format(&mut self, intent: Intent, cx: &mut Context<Self>) {
        if self.busy() {
            return;
        }
        self.error = None;
        let (Some(e), Some(Content::Format(f))) = (&self.format, self.content()) else {
            return;
        };
        let mut draft = match e.read(f, cx) {
            Err(error) => {
                self.error = Some(error);
                cx.notify();
                return;
            }
            Ok(draft) => draft,
        };
        match intent {
            Intent::Save | Intent::Copy => {
                if matches!(intent, Intent::Copy) {
                    draft.id = e.copy_id.clone();
                    draft.template_version = 0;
                    draft.name.push_str(" 副本");
                    if draft.model_name == f.model_name
                        && let Some(model) = &mut draft.model_name
                    {
                        model.push_str(&format!(" - {}", &draft.id[7..15]));
                    }
                }
                self.save(Write::Format(Box::new(draft)), cx);
            }
            Intent::Preview => {
                let sample = e.sample.each_ref().map(|v| text(v, cx));
                let db = self.dir.join("lexdistill.db");
                let task = cx.spawn(async move |this, cx| {
                    let result = cx
                        .background_spawn(async move { formats::preview(&db, &draft, sample) })
                        .await;
                    let _ = this.update(cx, |s, cx| {
                        s.request = None;
                        match result {
                            Ok(out) => {
                                if let Some(form) = s.format.as_mut() {
                                    form.preview = Some(out);
                                    s.scroll = ScrollHandle::new()
                                }
                            }
                            Err(err) => s.error = Some(err),
                        }
                        cx.notify();
                    });
                });
                self.request = Some(Request {
                    _pending: task,
                    writing: false,
                });
                cx.notify();
            }
        }
    }

    pub(super) fn format_editor(&self, cx: &Context<Self>) -> Div {
        let Some(e) = &self.format else { return div() };
        let busy = self.busy();
        let body = v_flex().w_full().min_w_0().flex_shrink_0().gap_3();
        if let Some(p) = &e.preview {
            return body
                .child("示例文本预览 · HTML 与 CSS 样式由 Anki 呈现")
                .children(p.issues.iter().cloned().map(|s| div().text_sm().child(s)))
                .children(
                    [("正面", &p.front), ("背面", &p.back)].map(|(label, value)| {
                        v_flex()
                            .gap_2()
                            .child(div().text_sm().text_color(self.ink().muted).child(label))
                            .child(
                                div()
                                    .p_4()
                                    .bg(self.ink().panel)
                                    .rounded_lg()
                                    .child(value.clone()),
                            )
                    }),
                )
                .child(
                    h_flex().child(
                        Button::new("format-back")
                            .outline()
                            .label("继续编辑")
                            .on_click(cx.listener(|s, _, _, cx| {
                                if let Some(e) = s.format.as_mut() {
                                    e.preview = None;
                                    cx.notify();
                                }
                            })),
                    ),
                );
        }
        let row = |labels: [&'static str; 3], fields: &[Field; 3]| {
            h_flex()
                .gap_2()
                .children(labels.into_iter().zip(fields).map(|(label, f)| {
                    v_flex()
                        .flex_1()
                        .min_w_0()
                        .gap_1()
                        .child(div().text_sm().child(label))
                        .child(Input::new(f).aria_label(label).disabled(busy))
                }))
        };
        let button = |id: &'static str, label: &'static str| {
            Button::new(id).label(label).small().disabled(busy)
        };
        let help = "字段顺序需与 Anki 一致。可使用 {expression}、{reading}、{glossary}、{sentence} 等标记。";
        body.child(
            h_flex()
                .gap_2()
                .flex_wrap()
                .child(
                    button("preview-format", "预览")
                        .outline()
                        .on_click(cx.listener(|s, _, _, cx| s.apply_format(Intent::Preview, cx))),
                )
                .child(
                    button("save-format", "保存模板")
                        .primary()
                        .on_click(cx.listener(|s, _, _, cx| s.apply_format(Intent::Save, cx))),
                )
                .child(
                    button("copy-format", "另存副本")
                        .outline()
                        .on_click(cx.listener(|s, _, _, cx| s.apply_format(Intent::Copy, cx))),
                ),
        )
        .child(row(["名称", "Anki 牌组", "笔记类型"], &e.meta))
        .child(row(["示例词", "读音", "释义"], &e.sample))
        .child(div().text_sm().text_color(self.ink().muted).child(help))
        .children(e.fields.iter().enumerate().map(|(i, (key, value))| {
            h_flex()
                .gap_2()
                .child(
                    div()
                        .w(px(132.))
                        .child(Input::new(key).aria_label("字段名").disabled(busy)),
                )
                .child(
                    div().flex_1().min_w_0().child(
                        Textarea::new(value)
                            .aria_label("字段映射")
                            .h(px(54.))
                            .disabled(busy),
                    ),
                )
                .child(
                    Button::new(("rm-mapping", i))
                        .small()
                        .ghost()
                        .label("移除")
                        .disabled(busy || e.fields.len() == 1)
                        .on_click(cx.listener(move |s, _, _, cx| {
                            if let Some(e) = &mut s.format
                                && i < e.fields.len()
                                && e.fields.len() > 1
                            {
                                e.fields.remove(i);
                                cx.notify();
                            }
                        })),
                )
        }))
        .child(
            h_flex().child(
                button("add-mapping", "添加字段")
                    .outline()
                    .disabled(busy || e.fields.len() >= 32)
                    .on_click(cx.listener(|s, _, w, cx| {
                        if let Some(e) = &mut s.format
                            && e.fields.len() < 32
                        {
                            e.fields.push((field("", w, cx), area("", w, cx)));
                            cx.notify();
                        }
                    })),
            ),
        )
        .children(
            ["正面模板", "背面模板", "CSS"]
                .into_iter()
                .zip(&e.sides)
                .map(|(label, input)| {
                    v_flex().gap_1().child(label).child(
                        Textarea::new(input)
                            .aria_label(label)
                            .h(px(124.))
                            .disabled(busy),
                    )
                }),
        )
    }
}
