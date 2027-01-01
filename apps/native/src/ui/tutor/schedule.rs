//! A proposal is untrusted data. Only the native client can choose a route.
use super::*;
use serde::{Deserialize, Serialize};

pub(super) fn code(lang: Language) -> &'static str {
    match lang {
        Language::En => "en",
        Language::Ja => "ja",
        Language::Ko => "ko",
    }
}

const PROMPT: &str = r#"学习安排 v1。根据末尾目标分配学习时间，只返回一个 JSON 对象，无 Markdown。示例 {"language":"ja","minutes":20,"steps":[{"tool":"words","minutes":8,"task":"从单词表挑几个词，各造一句。"},{"tool":"review","minutes":12,"task":"翻卡前先回忆词义。"}]}。按用户的目标语种填写 language（en/ja/ko），未指定用当前语种。按用户要求填写总分钟数，未指定用20，范围1至120。安排1至5步，分钟数为正整数，合计等于总分钟数。每种工具最多一次。tool 仅限 words 单词表、reading 阅读练习、questions 本地题库、review 到期复习、alphabet 日语假名或韩文字母。每步 task 用单行中文给出具体学习方法，限48字。不要假设已有题量、指定资源或学情，不执行任何操作。当前语种 "#;

pub(super) fn request(lang: Language, text: &str) -> String {
    format!("{PROMPT}{}。\n\n{}", code(lang), text.trim())
}

// Keep the original prompt recognisable in existing local transcripts.
const GUIDED: &str = "本轮按学情安排。先根据目标选择必要的只读查询，逐项等待授权。复习用 due_cards，薄弱项用 weak_skills，需要整体情况时才查 skill_totals。每种最多一次。只依据当前语种成功返回的统计安排时间。到期为零时不要排复习，未练习不等于答错。拒绝、超时或失败时不要重试或猜测，按明确目标安排。不要把个人统计写进任务。只生成计划，不执行操作。\n";

pub(super) fn guided(lang: Language, text: &str) -> String {
    format!("{GUIDED}{}", request(lang, text))
}

pub(super) fn goal(lang: Language, text: &str) -> Option<&str> {
    text.strip_prefix(GUIDED)
        .unwrap_or(text)
        .strip_prefix(PROMPT)?
        .strip_prefix(code(lang))?
        .strip_prefix("。\n\n")
        .filter(|s| !s.trim().is_empty())
}

mod guide;
pub(in crate::ui) mod pick;
mod preview;
mod recap;
pub(in crate::ui) use recap::Totals;
mod run;
pub(in crate::ui) use run::{Paused, Run};

#[derive(Serialize, Deserialize, Copy, Clone, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Tool {
    Words,
    Reading,
    Questions,
    Review,
    Alphabet,
}

impl Tool {
    fn route(self) -> Route {
        Route::Main(match self {
            Self::Words => Panel::Words,
            Self::Reading => Panel::Reading,
            Self::Questions => Panel::Questions,
            Self::Review => Panel::Review,
            Self::Alphabet => return Route::Alphabet,
        })
    }
    fn name(self, lang: Language) -> &'static str {
        if self == Self::Alphabet {
            if lang == Language::Ja {
                "五十音"
            } else {
                "韩文字母"
            }
        } else {
            self.route().panel().title()
        }
    }
    fn contains(self, route: &Route) -> bool {
        match self {
            Self::Alphabet => matches!(route, Route::Alphabet | Route::Letter(_)),
            Self::Review => matches!(route, Route::Main(Panel::Review)),
            _ => route.panel() == self.route().panel(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Step {
    tool: Tool,
    minutes: u8,
    task: String,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Plan {
    language: Language,
    minutes: u8,
    steps: Vec<Step>,
}

const INVALID: &str = "计划格式、工具或时间分配无效，请调整后重试。";
impl Plan {
    fn parse(lang: Language, raw: &str) -> Result<Self, &'static str> {
        mode::decode::<Self>(raw).ok_or(INVALID)?.validate(lang)
    }

    fn validate(self, lang: Language) -> Result<Self, &'static str> {
        let plan = self;
        if plan.language != lang {
            return Err("目标语种与当前档案不同，请切换语种后重新安排。");
        }
        if !(1..=120).contains(&plan.minutes)
            || !(1..=5).contains(&plan.steps.len())
            || plan.steps.iter().map(|s| u16::from(s.minutes)).sum::<u16>()
                != u16::from(plan.minutes)
        {
            return Err(INVALID);
        }
        for (i, step) in plan.steps.iter().enumerate() {
            if step.minutes == 0
                || step.task.trim().is_empty()
                || step.task.chars().count() > 48
                || step.task.chars().any(char::is_control)
                || (step.tool == Tool::Alphabet && lang == Language::En)
                || plan.steps[..i].iter().any(|s| s.tool == step.tool)
            {
                return Err(INVALID);
            }
        }
        Ok(plan)
    }
}

#[derive(Default)]
pub(super) struct Proposals(std::collections::HashMap<Uuid, Result<Plan, &'static str>>);
impl Proposals {
    pub(super) fn sync(&mut self, lang: Language, state: &Snapshot) {
        self.0.clear();
        for (i, t) in state.turns.iter().enumerate() {
            if !t.cancelled
                && (i + 1 < state.turns.len() || state.phase == Phase::Ready)
                && goal(lang, &t.question).is_some()
            {
                self.0.insert(t.id, Plan::parse(lang, &t.answer));
            }
        }
    }
}

pub(super) struct Start {
    id: Uuid,
    plan: Plan,
}
impl EventEmitter<Start> for Pane {}
