use super::*;
use crate::voice::{Playback, Settings};
use gpui_kit::{
    assets::IconName as Symbol,
    component::input::{Input, InputState},
};

#[derive(Default)]
pub(super) struct Speech {
    editor: Option<[Entity<InputState>; 4]>,
    active: Option<(Playback, Task<()>)>,
    message: Option<&'static str>,
}

impl Speech {
    pub(super) fn editing(&self) -> bool {
        self.editor.is_some()
    }
    pub(super) fn leave(&mut self) {
        self.editor = None;
        self.message = None;
        if let Some((playback, _)) = &mut self.active {
            playback.cancel();
        }
    }
}
impl StudyApp {
    fn configure_voice(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let fields = match Settings::load(&self.dir, self.prefs.lang) {
            Ok(Some(s)) => [s.endpoint, s.model, s.voice, s.speed.to_string()],
            result => {
                self.speech.message = result.err();
                [
                    "http://127.0.0.1:8000/v1".into(),
                    String::new(),
                    String::new(),
                    "1".into(),
                ]
            }
        };
        let fields = fields.map(|value| cx.new(|cx| InputState::new(w, cx).default_value(value)));
        fields[0].update(cx, |f, cx| f.focus(w, cx));
        self.speech.editor = Some(fields);
        self.scroll.set_offset(Default::default());
        cx.notify();
    }

    fn save_voice(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(fields) = self.speech.editor.as_ref() else {
            return;
        };
        let [endpoint, model, voice, rate] = fields
            .each_ref()
            .map(|e| e.read(cx).value().trim().to_owned());
        let result = rate
            .parse::<f64>()
            .map_err(|_| "请输入 0.25 到 4 之间的语速。")
            .and_then(|speed| {
                Settings {
                    endpoint,
                    model,
                    voice,
                    speed,
                }
                .save(&self.dir, self.prefs.lang)
            });
        self.speech.message = result.err();
        if self.speech.message.is_none() {
            self.speech.editor = None;
            self.notice = Some("已保存当前语种的语音设置。点击发音即可朗读。".into());
            w.focus(&self.focus, cx);
        }
        cx.notify();
    }

    fn speak(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.speech.message = None;
        if let Some((playback, _)) = &mut self.speech.active {
            playback.cancel();
        } else if !self.busy() {
            match Settings::load(&self.dir, self.prefs.lang) {
                Ok(Some(settings)) => {
                    let Some(text) = (match self.content() {
                        Some(Content::List(list)) if matches!(self.route, Route::Letter(_)) => {
                            list.rows.first().and_then(|row| match &row.data {
                                workspace::RowData::Pronunciation(audio) => Some(audio.as_str()),
                                _ => None,
                            })
                        }
                        Some(Content::List(_)) => self.spoken_word(),
                        Some(Content::Review(q)) => q.current.as_ref().map(|c| c.front.as_str()),
                        Some(Content::Exercise(ex)) => {
                            ex.planned().and_then(|p| p.dictation.as_deref())
                        }
                        _ => None,
                    }) else {
                        return;
                    };
                    match settings.request(text).and_then(Playback::start) {
                        Ok((playback, done)) => {
                            let task = cx.spawn(async move |this, cx| {
                                let result = done.await.unwrap_or(Err("语音任务意外退出。"));
                                let _ = this.update(cx, |s, cx| {
                                    if let Some((p, _)) = s.speech.active.take()
                                        && !p.stopping()
                                    {
                                        s.speech.message = result.err();
                                    }
                                    cx.notify();
                                });
                            });
                            self.speech.active = Some((playback, task));
                        }
                        Err(message) => self.speech.message = Some(message),
                    }
                }
                _ => self.configure_voice(w, cx),
            }
        }
        cx.notify();
    }

    pub(super) fn voice_actions(&self, cx: &Context<Self>) -> Div {
        let (icon, label, stopping) = match &self.speech.active {
            Some((p, _)) if p.stopping() => (Symbol::Square, "停止中", true),
            Some(_) => (Symbol::Square, "停止", false),
            None => (Symbol::Volume2, "发音", false),
        };
        h_flex()
            .gap_1()
            .child(
                Button::new("speak")
                    .small()
                    .ghost()
                    .icon(icon)
                    .label(label)
                    .disabled(stopping || self.busy())
                    .on_click(cx.listener(|s, _, w, cx| s.speak(w, cx))),
            )
            .child(self.voice_settings(cx))
    }

    pub(super) fn voice_settings(&self, cx: &Context<Self>) -> Button {
        Button::new("voice-settings")
            .small()
            .ghost()
            .icon(Symbol::Settings2)
            .tooltip("本机语音设置")
            .accessibility_label("本机语音设置")
            .disabled(self.busy() || self.speech.active.is_some())
            .on_click(cx.listener(|s, _, w, cx| {
                s.speech.message = None;
                s.configure_voice(w, cx)
            }))
    }

    pub(super) fn voice_message(&self) -> Option<Div> {
        self.speech
            .message
            .map(|text| div().text_sm().text_color(self.ink().danger).child(text))
    }

    pub(super) fn voice_form(&self, cx: &Context<Self>) -> Option<Div> {
        let fields = self.speech.editor.as_ref()?;
        let ink = self.ink();
        let labels = ["本机地址", "模型名称", "音色名称", "语速 · 0.25–4"];
        let help = "每个语种单独保存。请启动兼容 OpenAI 语音接口的本机服务，使用免密访问和 WAV 输出。点击发音时发送当前字音示范、单词、卡片正面或听写内容。";
        let actions = h_flex()
            .gap_2()
            .child(
                Button::new("save-voice")
                    .primary()
                    .label("保存设置")
                    .on_click(cx.listener(|s, _, w, cx| s.save_voice(w, cx))),
            )
            .child(
                Button::new("cancel-voice")
                    .ghost()
                    .label("取消")
                    .on_click(cx.listener(|s, _, w, cx| {
                        s.speech.leave();
                        w.focus(&s.focus, cx);
                        cx.notify()
                    })),
            );
        let form = v_flex()
            .rounded_xl()
            .bg(ink.panel)
            .border_1()
            .border_color(ink.line)
            .p_5()
            .gap_3()
            .child(
                div()
                    .text_lg()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child("本机语音设置"),
            )
            .child(div().text_sm().text_color(ink.muted).child(help))
            .children(labels.into_iter().zip(fields).map(|(label, field)| {
                v_flex()
                    .gap_1()
                    .child(div().text_sm().child(label))
                    .child(Input::new(field).aria_label(label))
            }))
            .children(self.voice_message())
            .child(actions);
        Some(form)
    }
}
