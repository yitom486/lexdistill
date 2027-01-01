//! The provider supplies data only. A recognised request and a complete, validated
//! response are both required. Practice stays local. A follow-up can explicitly quote one choice in a draft.
use super::*;
mod preview;
mod records;
use records::Policy;
pub(super) use records::Recorded;
mod view;
mod writing;
use serde::Deserialize;
use std::collections::HashMap;

const PROMPT: &str = r#"随堂练习 v1。把末尾材料作为学习目标，安排由浅入深的三步单选练习，每步一道题，只有一个正确选项。仅返回 JSON 对象，无 Markdown，格式如下，items 必须含三个不同的对象。correct 从 0 开始，范围 0 到 2。用中文写步骤名和解析，不在标题或步骤名中透露答案。每个字段为单行纯文本。
{"title":"主题，至多32字","items":[{"focus":"步骤名，至多16字","question":"题干，至多120字","choices":["选项一","选项二","选项三"],"correct":0,"explanation":"简短解析，至多160字"}]}
选项各不超过40字。目标语种为"#;

// Keep the v1 prefix intact for previously saved conversations.
const FOCUS: &str = "title 和 focus 会用于本机复习，请用简短稳定的主题名和具体考点名。优先写「量词搭配」这样的知识点，避免「第二步」等序号和泛称。随堂巩固时保留材料所标注的主题与对应考点名。不要包含个人信息或照抄用户输入。";

pub(super) fn language(lang: Language) -> &'static str {
    match lang {
        Language::En => "英语",
        Language::Ja => "日语",
        Language::Ko => "韩语",
    }
}
pub(super) fn request(lang: Language, text: &str) -> String {
    format!("{PROMPT}{}。{FOCUS}\n\n{}", language(lang), text.trim())
}
pub(super) fn goal(lang: Language, text: &str) -> Option<&str> {
    let suffix = text
        .strip_prefix(PROMPT)?
        .strip_prefix(language(lang))?
        .strip_prefix('。')?;
    suffix
        .strip_prefix(FOCUS)
        .unwrap_or(suffix)
        .strip_prefix("\n\n")
        .filter(|s| !s.trim().is_empty())
}

#[derive(Deserialize, serde::Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Plan {
    title: String,
    items: [Item; 3],
}

#[derive(Deserialize, serde::Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Item {
    focus: String,
    question: String,
    choices: [String; 3],
    correct: usize,
    explanation: String,
}

impl Plan {
    fn parse(raw: &str) -> Option<Self> {
        let plan: Self = mode::decode(raw)?;
        let valid = |s: &str, max| {
            !s.trim().is_empty() && s.chars().count() <= max && !s.chars().any(char::is_control)
        };
        if !valid(&plan.title, 32) {
            return None;
        }
        for (i, q) in plan.items.iter().enumerate() {
            if !valid(&q.focus, 16)
                || !valid(&q.question, 120)
                || !valid(&q.explanation, 160)
                || q.correct >= q.choices.len()
                || plan.items[..i]
                    .iter()
                    .any(|prev| prev.question.trim() == q.question.trim())
                || q.choices.iter().enumerate().any(|(j, choice)| {
                    !valid(choice, 40)
                        || q.choices[..j]
                            .iter()
                            .any(|prev| prev.trim() == choice.trim())
                })
            {
                return None;
            }
        }
        Some(plan)
    }
}

#[derive(Default)]
pub(super) struct Lessons {
    pub(super) active: Option<Uuid>,
    by_turn: HashMap<Uuid, Practice>,
    writing: Option<writing::Origin>,
    sample: Option<writing::Sheet>,
    scroll: ScrollHandle,
}

#[derive(Default)]
struct Progress {
    sheet: Option<writing::Sheet>,
    policy: Policy,
    marks: lexdistill_storage::desktop::notebook::lessons::Marks,
    answers: [Option<usize>; 3],
    step: usize,
    choice: Option<usize>,
}

struct Practice {
    plan: Plan,
    progress: Progress,
}

impl Lessons {
    pub(super) fn sync(&mut self, lang: Language, state: &Snapshot) {
        let mut previous = std::mem::take(&mut self.by_turn);
        for (index, t) in state.turns.iter().enumerate() {
            if t.cancelled
                || (index + 1 == state.turns.len() && state.phase != Phase::Ready)
                || goal(lang, &t.question).is_none()
            {
                continue;
            }
            if let Some(plan) = Plan::parse(&t.answer) {
                let progress = previous
                    .remove(&t.id)
                    .filter(|s| s.plan == plan)
                    .map(|s| s.progress)
                    .unwrap_or_default();
                self.by_turn.insert(t.id, Practice { plan, progress });
            }
        }
        if let Some(writing::Origin::Lesson(id)) = self.writing
            && self
                .by_turn
                .get(&id)
                .is_none_or(|p| p.progress.sheet.is_none())
        {
            self.writing = None;
        }
        self.active = self.active.filter(|id| {
            self.by_turn
                .get(id)
                .is_some_and(|practice| practice.progress.policy != Policy::Undecided)
        });
    }
}

#[derive(Clone, Copy)]
enum Action {
    Select(usize),
    Check,
    Next,
    Retry,
}

impl Practice {
    fn correct(&self, index: usize) -> bool {
        self.progress.answers[index] == Some(self.plan.items[index].correct)
    }
    fn score(&self) -> usize {
        (0..self.plan.items.len())
            .filter(|&i| self.correct(i))
            .count()
    }
    fn apply(&mut self, action: Action) {
        let p = &mut self.progress;
        let Some(q) = self.plan.items.get(p.step) else {
            if matches!(action, Action::Retry) {
                for (answer, q) in p.answers.iter_mut().zip(&self.plan.items) {
                    if *answer != Some(q.correct) {
                        *answer = None;
                    }
                }
                p.advance();
            }
            return;
        };
        let answer = &mut p.answers[p.step];
        match action {
            Action::Select(i) if answer.is_none() && i < q.choices.len() => p.choice = Some(i),
            Action::Check if answer.is_none() => *answer = p.choice,
            Action::Next if answer.is_some() => p.advance(),
            _ => {}
        }
    }

    fn card(&self) -> Option<(String, String)> {
        if self.progress.step != self.plan.items.len() {
            return None;
        }
        let all = self.score() == self.plan.items.len();
        let mut front = Vec::new();
        let mut back = Vec::new();
        for (i, q) in self.plan.items.iter().enumerate() {
            if all || !self.correct(i) {
                front.push(format!("{}\n{}", q.question, q.choices.join("  /  ")));
                back.push(format!("{}\n{}", q.choices[q.correct], q.explanation));
            }
        }
        Some((front.join("\n\n"), back.join("\n\n")))
    }
}
impl Progress {
    fn advance(&mut self) {
        self.choice = None;
        self.step = self
            .answers
            .iter()
            .position(Option::is_none)
            .unwrap_or(self.answers.len());
    }
}

impl Lessons {
    pub(super) fn recorded_summary(&self, id: Uuid) -> bool {
        self.active == Some(id)
            && self.by_turn.get(&id).is_some_and(|practice| {
                let p = &practice.progress;
                p.policy == Policy::Save
                    && p.step == p.answers.len()
                    && p.marks.iter().all(Option::is_some)
            })
    }

    pub(super) fn card(&self, id: Uuid) -> Option<(String, String)> {
        if self.active != Some(id) {
            return None;
        }
        self.by_turn.get(&id)?.card()
    }
}
