use super::*;

#[derive(serde::Serialize, serde::Deserialize, Clone, Copy, Default, PartialEq, Eq)]
pub(super) enum Mode {
    #[default]
    Chat,
    Lesson,
    Schedule,
    Weekly,
}

// A short, explicit timed study request gets a visible plan suggestion.
// It carries no permission and is never restored with a temporary draft.
#[derive(Default, Clone, Copy, PartialEq, Eq)]
pub(super) enum Suggestion {
    #[default]
    None,
    Plan,
    Weekly,
    Pick,
    Dismissed,
}

impl Suggestion {
    pub(super) fn update(self, text: &str) -> Self {
        let text = text.trim();
        if text.is_empty() {
            return Self::None;
        }
        if self == Self::Dismissed {
            return self;
        }
        if crate::pick::Kind::parse(text).is_some() {
            Self::Pick
        } else if weekly::requested(text) {
            Self::Weekly
        } else if timed_goal(text) {
            Self::Plan
        } else {
            Self::None
        }
    }
}

fn timed_goal(text: &str) -> bool {
    if text.len() > 360
        || text.contains(['\n', '\r', '“', '”', '「', '」', '"'])
        || ["翻译", "怎么说", "不要", "不用", "别帮", "不想", "解释"]
            .iter()
            .any(|s| text.contains(s))
    {
        return false;
    }
    let Some((before, _)) = text.split_once("分钟") else {
        return false;
    };
    before.trim_end().ends_with(|c: char| c.is_ascii_digit())
        && [
            "帮我练",
            "帮我学",
            "帮我复习",
            "陪我练",
            "带我练",
            "安排学习",
            "学习计划",
            "帮我安排",
            "我要练",
            "我想练",
        ]
        .iter()
        .any(|s| text.contains(s))
}

impl Pane {
    pub(super) fn output_mode(&self) -> Mode {
        if matches!(self.mode, Mode::Chat | Mode::Schedule) && self.suggestion == Suggestion::Weekly
        {
            Mode::Weekly
        } else if self.mode == Mode::Chat && self.suggestion == Suggestion::Plan {
            Mode::Schedule
        } else {
            self.mode
        }
    }
}

impl Mode {
    pub(super) fn goal(lang: Language, text: &str) -> Option<&str> {
        lesson::goal(lang, text)
            .or_else(|| schedule::goal(lang, text))
            .or_else(|| weekly::goal(lang, text))
    }
    pub(super) fn message(
        self,
        lang: Language,
        text: String,
        learning: bool,
    ) -> Result<String, &'static str> {
        let prompt = match self {
            Self::Chat => return Ok(text),
            Self::Weekly => weekly::request(lang, &text, learning),
            Self::Lesson => lesson::request(lang, &text),
            Self::Schedule if learning => schedule::guided(lang, &text),
            Self::Schedule => schedule::request(lang, &text),
        };
        if prompt.len() > 16 * 1024 {
            return Err("加入生成要求后超过 16 KiB，请缩短材料。");
        }
        Ok(prompt)
    }
    pub(super) fn send_label(self) -> &'static str {
        match self {
            Self::Chat => "发送",
            Self::Weekly => "生成周计划",
            Self::Lesson => "生成 3 题",
            Self::Schedule => "生成计划",
        }
    }
}

impl Pane {
    pub(super) fn mode_button(&self, mode: Mode, cx: &Context<Self>) -> Button {
        let (id, label) = match mode {
            Mode::Lesson => ("lesson-mode", "随堂练习"),
            Mode::Schedule | Mode::Weekly => ("schedule-mode", "学习安排"),
            Mode::Chat => unreachable!(),
        };
        let mode = if mode == Mode::Schedule && self.output_mode() == Mode::Weekly {
            Mode::Weekly
        } else {
            mode
        };
        Button::new(id)
            .small()
            .outline()
            .label(if self.output_mode() == mode {
                "返回问答"
            } else {
                label
            })
            .tooltip("切换本次提问的形式，保留草稿。Shift+Enter 换行")
            .disabled(self.task.is_some())
            .on_click(cx.listener(move |p, _, w, cx| {
                let leave = p.output_mode() == mode;
                p.mode = if leave { Mode::Chat } else { mode };
                if p.has_text {
                    p.suggestion = Suggestion::Dismissed;
                }
                p.draft_error = None;
                if let Some(e) = &p.editor {
                    e.update(cx, |e, cx| e.focus(w, cx));
                }
                cx.notify();
            }))
    }
}

pub(super) fn decode<T: serde::de::DeserializeOwned>(raw: &str) -> Option<T> {
    if raw.len() > 16 * 1024 {
        return None;
    }
    let raw = raw.trim();
    let data = raw
        .strip_prefix("```json")
        .and_then(|s| s.strip_suffix("```"))
        .unwrap_or(raw);
    serde_json::from_str(data).ok()
}

#[cfg(test)]
mod tests {
    use super::timed_goal;
    #[test]
    fn guided_session_recognizes_direct_requests_only() {
        assert!(timed_goal("我今天只有 20 分钟，帮我练日语"));
        for text in [
            "20 分钟用日语怎么说",
            "帮我练日语",
            "帮我翻译：帮我练20分钟英语",
            "不要帮我安排20分钟的任务",
            "课文\n帮我练日语20分钟",
        ] {
            assert!(!timed_goal(text));
        }
    }
}
