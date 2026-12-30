use super::*;
use crate::assessment::suggestions::{Mode, Read, Start, read, utc};
use std::sync::Arc;

#[derive(Deserialize)]
struct Report {
    minimum: u32,
    groups: Vec<Group>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Group {
    task: Task,
    skill_id: String,
    conditions: Conditions,
    stage: Stage,
    retention: Score,
    follow_up: FollowUp,
    transfer: Option<Transfer>,
    retry: Option<serde_json::Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stage {
    state: String,
    recent: Score,
    earlier: Option<Score>,
    latest_at: Option<String>,
    example: Option<Position>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FollowUp {
    missed: u32,
    tested: u32,
    corrected: u32,
    last_miss_at: Option<String>,
    next: Option<Next>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Next {
    eligible_at: String,
    paper_id: String,
    origin_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Transfer {
    anchor: Position,
    example: Option<Position>,
    recent: Score,
    state: String,
    eligible_at: String,
}

const INVALID: &str = "分项进度与作答依据不符，请重新读取。";

pub(super) fn stage_name(state: &str) -> Option<&'static str> {
    Some(match state {
        "unknown" => "暂无独立记录",
        "collect" => "积累样本",
        "practice" => "需要巩固",
        "retest" => "等待复测",
        "reproduced" => "跨天复现",
        _ => return None,
    })
}

impl Group {
    fn row(self, lang: Language, minimum: u32, primary: bool) -> Result<Row, String> {
        let stage = self.stage;
        let independent = &self.conditions.solo_new;
        let retained = self.retention;
        let f = self.follow_up;
        if independent.correct > independent.total
            || retained.correct > retained.total
            || retained.total > independent.correct
            || f.missed != independent.total - independent.correct
            || f.tested > f.missed
            || f.corrected > f.tested
            || f.next.is_some() != (f.missed > f.corrected)
            || f.next.is_some() != self.retry.is_some()
            || stage.recent.total > independent.total
            || stage.recent.correct > stage.recent.total
            || stage.example.is_some() != (stage.recent.total > 0)
            || stage.latest_at.is_some() != stage.example.is_some()
        {
            return Err(INVALID.into());
        }
        let state = stage_name(&stage.state).ok_or(INVALID)?;
        let tip = match stage.state.as_str() {
            "unknown" if independent.total == 0 => "先用新材料独立作答，交卷时标记是否使用帮助。",
            "collect" => "继续用新材料独立作答，样本还不够。",
            "practice" => "核对错题的判断依据，再换同一考点的新材料。",
            "retest" => "最近一组已达标，间隔至少 24 小时再开下一组。",
            "reproduced" if f.last_miss_at.is_some() => {
                "两组新材料都已达标，重做仍有错题，建议先复盘。"
            }
            "reproduced" => "两组新材料都已达标，可以尝试更难的材料。",
            _ => return Err(INVALID.into()),
        };
        let mut detail = vec![self.task.label()?];
        if let Some(date) = stage.latest_at {
            detail.push(format!("最近独立作答 {}", utc(&date)?));
        }
        let mut lines = vec![detail.join("   ·   ")];
        let mut attempts = scores(self.conditions.parts())?;
        if stage.recent.total > 0 && stage.recent.total != independent.total {
            attempts.push(format!("最近一组{}", stage.recent.label()));
        }
        if let Some(s) = stage.earlier {
            if s.correct > s.total {
                return Err(INVALID.into());
            }
            attempts.push(format!("早前一组{}", s.label()));
        }
        if !attempts.is_empty() {
            lines.push(attempts.join("   ·   "));
        }
        let mut notes = Vec::new();
        if independent.correct > 0 {
            notes.push(format!(
                "首答正确 {} 道   ·   跨日仍对 {}   ·   转错 {}   ·   未复测 {}",
                independent.correct,
                retained.correct,
                retained.total - retained.correct,
                independent.correct - retained.total
            ));
        }
        if f.missed > 0 {
            notes.push(format!(
                "首答错题 {} 道   ·   跨日独立重做 {}   ·   改对 {}   ·   仍错 {}   ·   待复测 {}",
                f.missed,
                f.tested,
                f.corrected,
                f.tested - f.corrected,
                f.missed - f.tested
            ));
        }
        let mut row = Row::new(
            format!("{}   ·   {state}", skill(&self.skill_id)),
            lines.join("\n"),
        );
        if let Some(p) = &stage.example
            && self.transfer.as_ref().and_then(|t| t.example.as_ref()) != Some(p)
        {
            let label = if stage.recent.correct < stage.recent.total {
                "核对最近错题"
            } else {
                "查看原题"
            };
            row = row.action(label, p.clone().link(Page::Stages));
        }
        if let (Some(next), Some(input)) = (f.next, self.retry) {
            let (label, mode) = if self.task.kind == "bundled" {
                if lang != Language::En || input["repeatPaperId"] != next.paper_id {
                    return Err(INVALID.into());
                }
                ("重做原卷", Mode::Check)
            } else {
                if input["origins"] != serde_json::json!([next.origin_id]) {
                    return Err(INVALID.into());
                }
                ("重练原题", Mode::Practice)
            };
            if input["mode"] != serde_json::json!(mode) {
                return Err(INVALID.into());
            }
            notes.push(format!(
                "最早计入复测的开卷时间为 {}。提前重练或使用帮助会重新计时。",
                utc(&next.eligible_at)?
            ));
            row = row.action(
                label,
                Action::Recommended(Arc::new(Start::Retry { lang, mode, input })),
            );
        }
        if self.transfer.as_ref().is_none_or(|t| t.state == "met") || f.last_miss_at.is_some() {
            notes.push(tip.into());
        }
        if let Some(t) = self.transfer {
            if t.recent.correct > t.recent.total {
                return Err(INVALID.into());
            }
            let hint = match t.state.as_str() {
                "collect" if t.recent.total < minimum => {
                    format!("还需 {} 篇新材料。", minimum - t.recent.total)
                }
                "practice" => "换材料后仍需巩固，建议先核对错题。".into(),
                "met" => "换材料后已达标。".into(),
                _ => return Err(INVALID.into()),
            };
            let score = if t.recent.total == 0 {
                String::new()
            } else {
                format!("{}。", t.recent.label())
            };
            notes.push(format!("换材料验证   ·   {score}{hint}从 {} 起开卷，只计同类独立首答，排除交卷前已入原文库的材料。",utc(&t.eligible_at)?));
            row = row.action("查看重做依据", t.anchor.link(Page::Stages));
            if let Some(p) = t.example {
                let label = if t.recent.correct < t.recent.total {
                    "查看换材料错题"
                } else {
                    "查看新材料原题"
                };
                row = row.action(label, p.link(Page::Stages));
            }
        }
        if primary && let Some(p) = stage.example {
            row = row.action("预览定向练习", Action::Open(Route::Focus(p)));
        }
        Ok(row.note(notes.join("\n")))
    }
}

pub(super) fn load(path: &Path, lang: Language) -> Result<List, String> {
    let report: Report = read(path, lang, Read::Stages)?;
    if report.minimum == 0 {
        return Err(INVALID.into());
    }
    let primary = crate::profile::load(path, None)?
        .profile
        .goals
        .target_language
        == lang;
    let rows = report
        .groups
        .into_iter()
        .map(|g| g.row(lang, report.minimum, primary))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(List::new(
        format!(
            "只用独立新材料判断进度。每组至少 {} 题，答对三分之二达标。同卷一起统计，两组间隔至少 24 小时。{}",
            report.minimum,
            if primary {
                ""
            } else {
                " AI 定向练习仅对主语种开放。"
            }
        ),
        "还没有题库作答。完成阅读检测或题库练习后再查看。",
        rows,
    ))
}
