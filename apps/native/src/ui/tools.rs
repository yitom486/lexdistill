//! A transient launcher. Opening or dismissing it leaves the underlying study view mounted.
use super::*;
use gpui_kit::{
    assets::IconName as Symbol,
    component::{
        WindowExt,
        command::{Command, CommandGroup, CommandItem, CommandState},
        dialog::DialogEntrance,
    },
};
mod launcher;

pub(super) enum Coach {
    Hint(String),
    Sentence(String),
    Discuss(String),
    Question(Route),
    Usage(String),
}

impl Coach {
    fn source<'a>(&self, s: &'a StudyApp) -> Option<(&'static str, &'a str)> {
        if s.speech.editing() {
            return None;
        }
        match (self, s.content()?) {
            (Self::Hint(_), _) if s.flipped => None,
            (Self::Hint(id) | Self::Sentence(id), Content::Review(q)) => {
                let card = q.current.as_ref().filter(|c| c.id == *id)?;
                Some(("卡片正面", &card.front))
            }
            (Self::Discuss(id), Content::Passage(p)) if *id == p.id => Some(("阅读正文", &p.body)),
            (Self::Question(route), Content::Exercise(ex))
                if *route == s.route && !ex.planned().is_some_and(|p| p.dictation.is_some()) =>
            {
                Some(("题干", &ex.prompt))
            }
            (Self::Usage(word), Content::List(_)) => {
                s.coaching_word().filter(|(_, term)| *term == word)
            }
            _ => None,
        }
    }

    pub(super) fn label(&self) -> (&'static str, &'static str) {
        match self {
            Self::Hint(_) => ("coach-hint", "给我线索"),
            Self::Sentence(_) => ("coach-sentence", "陪我造句"),
            Self::Discuss(_) => ("coach-discuss", "围绕正文提问"),
            Self::Question(_) => ("coach-question", "提示解题思路"),
            Self::Usage(_) => ("coach-usage", "练习这个词的用法"),
        }
    }
}

enum Tool {
    Go(Route),
    Ask(Coach),
}

type Group = (&'static str, Vec<(&'static str, Tool)>);

impl StudyApp {
    pub(super) fn alphabet_title(&self) -> Option<&'static str> {
        match self.prefs.lang {
            Language::En => None,
            Language::Ja => Some("日语五十音"),
            Language::Ko => Some("韩文字母"),
        }
    }

    fn coaching_word(&self) -> Option<(&'static str, &str)> {
        match (self.selected_word(), &self.route) {
            (Some(word), _) => Some(("当前单词", word)),
            (None, Route::Search(term)) => Some(("查询词", term)),
            _ => None,
        }
    }

    pub(super) fn coaching(&self) -> Vec<Coach> {
        if self.speech.editing() {
            return vec![];
        }
        match self.content() {
            Some(Content::Review(q)) => {
                let Some(c) = &q.current else { return vec![] };
                let mut items = Vec::new();
                if !self.flipped {
                    items.push(Coach::Hint(c.id.clone()))
                }
                items.push(Coach::Sentence(c.id.clone()));
                items
            }
            Some(Content::Passage(p)) => vec![Coach::Discuss(p.id.clone())],
            Some(Content::Exercise(ex)) if !ex.planned().is_some_and(|p| p.dictation.is_some()) => {
                vec![Coach::Question(self.route.clone())]
            }
            Some(Content::List(_)) => self
                .coaching_word()
                .map(|(_, word)| vec![Coach::Usage(word.to_owned())])
                .unwrap_or_default(),
            _ => vec![],
        }
    }

    pub(super) fn coach(
        &mut self,
        lang: Language,
        action: &Coach,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        use tutor::Draft;
        if self.busy() || self.prefs.lang != lang || self.speech.editing() {
            return;
        }
        let Some((_, text)) = action.source(self) else {
            return;
        };
        let source = text.to_owned();
        let draft = match action {
            Coach::Hint(_) => Draft::Hint(&source),
            Coach::Sentence(_) | Coach::Usage(_) => Draft::Sentence(&source),
            Coach::Question(_) => Draft::Question(&source),
            Coach::Discuss(_) => Draft::Discuss(&source),
        };
        self.stage_tutor(lang, draft, w, cx);
    }

    fn groups(&self) -> Vec<Group> {
        let mut groups = vec![];
        let actions = self.coaching();
        if !actions.is_empty() {
            groups.push((
                "AI 陪练 · 先写入草稿",
                actions
                    .into_iter()
                    .map(|a| (a.label().1, Tool::Ask(a)))
                    .collect(),
            ));
        }
        let mut quick = vec![];
        if let Some(title) = self.alphabet_title() {
            quick.push((title, Tool::Go(Route::Alphabet)));
        }
        quick.extend([
            ("添加卡片", Tool::Go(Route::NewCard)),
            ("导入文本", Tool::Go(Route::ImportText)),
            ("扫描教材", Tool::Go(Route::Scan)),
            ("Anki 设置", Tool::Go(Route::Anki)),
            ("卡片模板", Tool::Go(Route::Formats)),
        ]);
        groups.push(("直接开始", quick));
        groups.extend(Panel::GROUPS.iter().map(|(label, panels)| {
            (
                *label,
                panels
                    .iter()
                    .map(|p| (p.title(), Tool::Go(Route::Main(*p))))
                    .collect(),
            )
        }));
        groups.push((
            "偏好",
            vec![(
                Panel::Settings.title(),
                Tool::Go(Route::Main(Panel::Settings)),
            )],
        ));
        groups
    }
}

fn keywords(route: &Route, lang: Language) -> &'static str {
    match route {
        Route::NewCard => "制卡 新建卡片 做卡片",
        Route::Alphabet if lang == Language::Ja => "假名 平假名 片假名 五十音图 kana",
        Route::Alphabet => "韩语字母 辅音 元音 hangul",
        Route::Main(Panel::Dictionary) => {
            "字典 词典 查单词 中文反查 离线词典 安装词典 WordNet JMdict Kengdic dictionary"
        }
        Route::Main(Panel::Reading) => "读文章 阅读理解 reading",
        Route::Main(Panel::Review) => "复习卡 闪卡 flashcards",
        Route::Main(Panel::Assessments) => "组卷 出题 考试",
        Route::Main(Panel::Skills) => "雷达图",
        Route::Main(Panel::Plans) => "继续练习",
        Route::Main(Panel::Settings) => "偏好 目标 昵称",
        Route::Main(Panel::Words) => "背单词 收藏 核心词库 离线词包 主题词汇",
        _ => "",
    }
}
