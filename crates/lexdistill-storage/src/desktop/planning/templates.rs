use super::{
    Deserialize, Language, Serialize,
    route::{Route, Unit},
    signals::{Signals, alphabet},
};
pub const PRACTICE: &str = "step_practice_plan";

#[derive(Serialize, Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Step {
    pub id: String,
    pub kind: String,
    title: String,
    summary: String,
    navigate_to: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    skill_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub course_unit_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    trail_stage_id: Option<String>,
}
impl Step {
    fn new(id: &str, kind: &str, title: &str, summary: &str, tab: &str, target: u32) -> Self {
        Self {
            id: id.into(),
            kind: kind.into(),
            title: title.into(),
            summary: summary.into(),
            navigate_to: tab.into(),
            target_count: Some(target),
            skill_id: None,
            skill_name: None,
            course_unit_id: None,
            trail_stage_id: None,
        }
    }
    pub fn unit(u: &Unit) -> Self {
        let a = &u.activity;
        Self {
            id: format!("step_unit_{}", u.id),
            kind: a.plan_kind.clone(),
            title: u.title.clone(),
            summary: u.summary.clone(),
            navigate_to: a.navigate_to.clone(),
            target_count: a.target_count,
            skill_id: a.skill_id.clone(),
            skill_name: a.skill_name.clone(),
            course_unit_id: Some(u.id.clone()),
            trail_stage_id: None,
        }
    }
    fn advanced(&self) -> bool {
        matches!(
            self.id.as_str(),
            "step_grammar" | "step_reading" | "step_quiz"
        )
    }
    pub fn valid(&self) -> bool {
        !self.id.is_empty()
            && self.trail_stage_id.is_none()
            && matches!(
                self.kind.as_str(),
                "CARDS"
                    | "QUIZ"
                    | "READING"
                    | "NEW_WORDS"
                    | "MISTAKES"
                    | "GRAMMAR"
                    | "ALPHABET"
                    | "PRACTICE_PLAN"
            )
            && matches!(
                self.navigate_to.as_str(),
                "CARDS"
                    | "QUIZ"
                    | "READING"
                    | "TEXTBOOK"
                    | "MISTAKES"
                    | "KANA"
                    | "HANGUL"
                    | "RADAR"
                    | "PRACTICE_PLAN"
            )
    }
}
fn build(route: &Route, s: &Signals, lang: Language) -> Vec<Step> {
    let mut steps: Vec<_> = route
        .units
        .iter()
        .filter(|u| u.status == "available")
        .take(3)
        .map(|u| Step::unit(&u.unit))
        .collect();
    let novice = s.level == "NOVICE";
    let tab = if lang == Language::Ko {
        "HANGUL"
    } else {
        "KANA"
    };
    if novice && lang != Language::En && !steps.iter().any(|t| t.kind == "ALPHABET") {
        steps.push(Step::new(
            "step_alphabet",
            "ALPHABET",
            if lang == Language::Ko {
                "谚文跟读"
            } else {
                "五十音跟读"
            },
            "每次选一小组字母，先听音跟读，再做 5 道已学内容小测；完成次数不代表掌握。",
            tab,
            5,
        ));
    }
    if s.cards > 0 {
        steps.push(Step::new(
            "step_cards",
            "CARDS",
            "复习到期闪卡",
            &format!("按 FSRS 处理今日 {} 张到期卡片，巩固已学词汇。", s.cards),
            "CARDS",
            s.cards,
        ));
    } else if !steps.iter().any(|t| t.kind == "NEW_WORDS") {
        steps.push(Step::new(
            "step_new_words",
            "NEW_WORDS",
            "查词学新词",
            "词典或阅读划词加入生词本，并复习至少 1 张新卡。",
            "CARDS",
            1,
        ));
    }
    if !novice {
        if let Some((id, name)) = &s.weakness
            && !steps.iter().any(|t| t.skill_id.as_ref() == Some(id))
        {
            let mut step = Step::new(
                "step_grammar",
                "GRAMMAR",
                &format!("攻克薄弱项 · {name}"),
                "先看一句规则与例句，再做靶向练习，把薄弱点写回学情。",
                if alphabet(id) { tab } else { "QUIZ" },
                1,
            );
            step.skill_id = Some(id.clone());
            step.skill_name = Some(name.clone());
            steps.push(step);
        }
        let (title, summary, dest) = match &s.book {
            Some((book, Some(display))) => (
                format!("精读《{book}》{display}"),
                format!("继续读{display}：划词即转生词本；切到下一课后计划自动跟过去。"),
                "TEXTBOOK",
            ),
            Some((book, None)) => (
                format!("继续精读《{book}》"),
                format!("按阅读位置继续精读《{book}》；划词可直接转入 FSRS 生词本。"),
                "TEXTBOOK",
            ),
            None => (
                "精读一篇".into(),
                "完成一篇阅读理解；划词可直接转入 FSRS 生词本。".into(),
                "READING",
            ),
        };
        steps.push(Step::new(
            "step_reading",
            "READING",
            &title,
            &summary,
            dest,
            1,
        ));
        steps.push(Step::new(
            "step_quiz",
            "QUIZ",
            "自适应练习",
            &format!("完成今日 {} 道练习，把做题记录写回技能雷达。", s.quizzes),
            "QUIZ",
            s.quizzes,
        ));
    }
    if s.mistakes > 0 {
        steps.push(Step::new(
            "step_mistakes",
            "MISTAKES",
            "错题回炉",
            &format!("待攻克 {} 道；两连对即可出库。", s.mistakes),
            "MISTAKES",
            1,
        ));
    }
    steps.truncate(5);
    steps
}
pub(super) fn templates(
    existing: Option<&[Step]>,
    route: &Route,
    s: &Signals,
    lang: Language,
    today: bool,
) -> Vec<Step> {
    let mut steps = if let Some(frozen) = existing {
        let mut keep = frozen.to_vec();
        let advanced = s.level != "NOVICE";
        if today && advanced != keep.iter().any(Step::advanced) {
            keep.retain(|t| {
                if advanced {
                    t.id != "step_alphabet"
                } else {
                    !t.advanced()
                }
            });
            for step in build(route, s, lang) {
                if keep.iter().filter(|t| t.id != PRACTICE).count() >= 5 {
                    break;
                }
                let add = if advanced {
                    step.advanced()
                } else {
                    step.id == "step_alphabet"
                };
                if add && !keep.iter().any(|t| t.id == step.id) {
                    keep.push(step);
                }
            }
        }
        keep
    } else {
        build(route, s, lang)
    };
    if let Some((_, total)) = s.practice
        && !steps.iter().any(|t| t.id == PRACTICE)
    {
        steps.push(Step::new(
            PRACTICE,
            "PRACTICE_PLAN",
            "完成练习计划",
            "按自定义块组合完成今日练习运行；全部提交后本步自动完成。",
            "PRACTICE_PLAN",
            total,
        ));
    }
    steps
}
