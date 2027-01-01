//! Native weekly proposals always pass through the editable local command.
use super::*;
use crate::plan::templates::{KINDS, Schedule};
use gpui_kit::component::ActiveTheme;
use lexdistill_agent::tutor::weekly::{Plan, REQUEST};

const PLAIN: &str = "按目标生成每周练习草案 v1。只返回一个 JSON 对象，不含说明，格式示例 {\"name\":\"阅读提升\",\"weekdays\":[1,3,5],\"blocks\":[{\"kind\":\"READING\",\"count\":1}]}。不能读取学情。";
const GUIDED: &str = "按需逐次查询 practice_progress、weak_skills、due_cards 或 skill_totals，每项最多一次。调整计划时优先结合完成情况与薄弱项。practice_progress 统计最近30个UTC日新建练习的当前状态和最近最多200次题库作答。latestWrong 是按题去重后末次答错的题数。进行中或待批改不算失败，错题先巩固，样本不足不盲目加量。说明建议依据，不编造未授权信息。未练习不等于答错。拒绝、超时或失败时不重试，不猜测，仅按明确目标安排。调用 propose_weekly_plan 一次，使用本轮 turnId。最后简短说明理由，不要输出 JSON 或声称已保存。";
const RULES: &str = "制定每周重复的练习安排，每个选中日使用同样的内容。name 为 1 到 24 字的短标题，不带引号。weekdays 为不重复的星期数字，周日 0，周一至周六 1 到 6。blocks 为 1 至 8 组，kind 可用 QUIZ、VOCAB_REVIEW、VOCAB_NEW、READING、CLOZE、DICTATION、TRANSLATION、WRITING。每组 count 为 1 至 30 的整数，翻译和写作最多 20。不得包含档案、路径或其他操作。语种 ";

pub(super) fn requested(text: &str) -> bool {
    text.len() <= 360
        && !text.contains(['\n', '\r', '“', '”', '「', '」', '"', '《', '》'])
        && ![
            "怎么说",
            "如何调整",
            "怎么调整",
            "不调整",
            "别调整",
            "不要",
            "不用",
            "别帮",
            "不想",
            "解释",
            "帮我翻译",
            "翻译成",
        ]
        .iter()
        .any(|s| text.contains(s))
        && ["一周", "每周", "周计划", "这周", "下周"]
            .iter()
            .any(|s| text.contains(s))
        && ["安排", "制定", "规划", "帮我做", "生成", "给我", "调整"]
            .iter()
            .any(|s| text.contains(s))
        && ["练习", "学习", "训练", "复习", "周计划"]
            .iter()
            .any(|s| text.contains(s))
}

pub(super) fn request(lang: Language, text: &str, learning: bool) -> String {
    let head = if learning {
        format!("{REQUEST}{GUIDED}")
    } else {
        PLAIN.into()
    };
    format!("{head}{RULES}{}。\n\n{}", schedule::code(lang), text.trim())
}
pub(super) fn goal(lang: Language, text: &str) -> Option<&str> {
    text.strip_prefix(PLAIN)
        .or_else(|| text.strip_prefix(REQUEST)?.strip_prefix(GUIDED))?
        .strip_prefix(RULES)?
        .strip_prefix(schedule::code(lang))?
        .strip_prefix("。\n\n")
        .filter(|s| !s.trim().is_empty())
}

struct Preview {
    name: String,
    days: String,
    blocks: String,
    command: String,
}
fn command(plan: &Plan) -> Option<Preview> {
    if !plan.valid() {
        return None;
    }
    let days = Schedule::Weekly {
        weekdays: plan.weekdays.clone(),
    }
    .label();
    let blocks = plan
        .blocks
        .iter()
        .map(|b| {
            let (_, label) = KINDS.iter().find(|(key, _)| *key == b.kind)?;
            Some(format!("{label}{}", b.count))
        })
        .collect::<Option<Vec<_>>>()?
        .join("，");
    let text = format!("创建练习计划「{}」：每{days}，{blocks}", plan.name);
    matches!(
        crate::pick::Kind::parse(&text),
        Some(crate::pick::Kind::Workspace(
            crate::pick::command::Command::Create { .. }
        ))
    )
    .then(|| Preview {
        name: plan.name.clone(),
        days,
        blocks,
        command: text,
    })
}

impl Pane {
    fn weekly_draft(&self, id: Uuid) -> Option<Preview> {
        let t = self.state.turns.last()?;
        if t.id != id
            || t.cancelled
            || self.state.phase != Phase::Ready
            || self.state.error.is_some()
        {
            return None;
        }
        goal(self.lang, &t.question)?;
        if t.question.starts_with(REQUEST) {
            let proposal = self.state.weekly.as_ref()?;
            if !self.learning || self.saved.is_some() || proposal.turn_id != id {
                return None;
            }
            command(&proposal.plan)
        } else {
            command(&mode::decode::<Plan>(&t.answer)?)
        }
    }
    fn stage_week(&mut self, id: Uuid, compare: bool, w: &mut Window, cx: &mut Context<Self>) {
        let Some(plan) = self.weekly_draft(id) else {
            return;
        };
        let text = if compare {
            format!("调整周计划：每{}，{}", plan.days, plan.blocks)
        } else {
            plan.command
        };
        self.stage(Draft::Session(&text, false), w, cx);
        if self.draft_error.is_none() {
            self.suggestion = mode::Suggestion::Pick;
        }
    }
    pub(super) fn weekly_preview(&self, i: usize, topic: &str, cx: &Context<Self>) -> Div {
        let colors = cx.theme().colors;
        let turn = &self.state.turns[i];
        let id = turn.id;
        let row = v_flex()
            .gap_2()
            .flex_shrink_0()
            .child(
                div()
                    .p_3()
                    .rounded_lg()
                    .bg(colors.accent)
                    .child(topic.to_owned()),
            )
            .child(
                div()
                    .text_xs()
                    .text_color(colors.primary)
                    .child("每周练习 · 草案"),
            );
        let status =
            if turn.cancelled {
                "已停止，未保存。"
            } else if i + 1 != self.state.turns.len() {
                "此草案已过期，请重新生成。"
            } else if self.running() {
                if self.state.approval.is_some() {
                    "等待你授权学情查询…"
                } else {
                    "正在拟定每周安排…"
                }
            } else if let Some(plan) = self.weekly_draft(id) {
                return row
                    .child(
                        v_flex()
                            .rounded_lg()
                            .bg(colors.accent)
                            .p_3()
                            .gap_2()
                            .child(div().font_weight(FontWeight::SEMIBOLD).child(plan.name))
                            .child(div().text_sm().text_color(colors.primary).child(plan.days))
                            .child(div().text_sm().child(plan.blocks)),
                    )
                    .when(
                        turn.question.starts_with(REQUEST) && !turn.answer.is_empty(),
                        |r| r.child(div().text_sm().child(turn.answer.clone())),
                    )
                    .child(
                        div().text_xs().text_color(colors.muted_foreground).child(
                            "每周重复，选中日期使用相同题量。编辑后按 Enter 预览，再确认保存。",
                        ),
                    )
                    .child(
                        h_flex().flex_wrap().gap_2().children(
                            [
                                ("edit-weekly", "新建计划", false),
                                ("compare-weekly", "调整已有计划", true),
                            ]
                            .into_iter()
                            .map(|(key, label, compare)| {
                                Button::new(key)
                                    .outline()
                                    .label(label)
                                    .disabled(self.task.is_some())
                                    .on_click(cx.listener(move |p, _, w, cx| {
                                        p.stage_week(id, compare, w, cx)
                                    }))
                            }),
                        ),
                    );
            } else {
                "未收到有效的周计划，未保存。请检查目标后重新提问。"
            };
        row.child(
            div()
                .text_sm()
                .text_color(colors.muted_foreground)
                .child(status),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::{Plan, command};

    #[test]
    fn weekly_full_draft_is_editable() {
        use lexdistill_agent::tutor::weekly::Block;
        let plan = Plan {
            name: "题".repeat(24),
            weekdays: (0..7).collect(),
            blocks: (0..8)
                .map(|_| Block {
                    kind: "VOCAB_REVIEW".into(),
                    count: 30,
                })
                .collect(),
        };
        assert!(command(&plan).is_some());
    }
}
