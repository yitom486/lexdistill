use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    first: Score,
    repeat: Score,
    assisted: Score,
    familiar: Score,
    unknown: Score,
    delayed_same: Score,
    delayed_new: Score,
    days: u32,
    materials: u32,
    excluded: u32,
    breakdown: Breakdown,
    estimate: Option<Estimate>,
    remaining: u32,
    open_paper_id: Option<String>,
    recommendation: String,
    next_check_at: Option<String>,
    comparison: Option<Comparison>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Breakdown {
    supported: Score,
    contradicted: Score,
    missing: Score,
    missing_as_false: Option<u32>,
    false_as_missing: Option<u32>,
}
#[derive(Deserialize)]
struct Estimate {
    low: f64,
    high: f64,
    mean: f64,
}
#[derive(Deserialize)]
struct Window {
    first: Score,
    repeat: Score,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Comparison {
    before: Window,
    after: Window,
    eligible_at: String,
}

impl Report {
    fn advice(&self) -> Result<Row, String> {
        let heading = format!("英语阅读检测   ·   剩余 {} 篇新材料", self.remaining);
        let start = |detail: &'static str| {
            Row::new(heading.clone(), detail).action(
                "开始检测",
                Action::Recommended(Arc::new(Start::Reading(new_id()))),
            )
        };
        Ok(match (self.recommendation.as_str(), &self.open_paper_id) {
            ("resume", Some(id)) => Row::new(heading, "上次检测尚未交卷。")
                .action("继续检测", Action::Open(Route::Paper(id.clone()))),
            ("start", None) => start("先独立完成一组新材料，再查看判断依据。"),
            ("verify", None) => start("还缺少独立首答记录，建议用新材料验证。"),
            ("fresh", None) => start("可以换一组新材料复测。"),
            ("wait", None) => Row::new(
                heading,
                format!(
                    "建议在 {} 后刷新，再用新材料复测。",
                    utc(self.next_check_at.as_deref().ok_or("缺少复测时间。")?)?
                ),
            ),
            ("exhausted", None) => Row::new(heading, "新材料已不足一组，可在试卷记录里复盘。")
                .action("试卷记录", Action::Open(Route::PaperHistory)),
            _ => return Err("检测状态与试卷记录不符，请重新读取。".into()),
        })
    }
}

pub fn report(path: &Path, lang: Language) -> Result<List, String> {
    if lang != Language::En {
        return Err("请在英语档案中查看阅读报告。".into());
    }
    let r: Report = read(path, lang, Read::Profile)?;
    let summary = format!(
        "{} 天   ·   {} 篇材料   ·   已排除 {} 题。只统计本机阅读检测，不换算考试等级。",
        r.days, r.materials, r.excluded
    );
    let mut rows = vec![r.advice()?];
    if r.materials == 0 && r.comparison.is_none() {
        rows.push(
            Row::new("独立作答", "暂无记录。交卷后会分开显示首次作答和重做成绩。")
                .note("复测请至少间隔 24 小时，使用帮助时请如实标记。"),
        );
        return Ok(List::new(summary, "", rows));
    }
    let estimate = match r.estimate {
        Some(e) => format!(
            "独立首答正确率估计 {:.0}%   ·   90% 可信区间 {:.0}%–{:.0}%",
            e.mean * 100.,
            e.low * 100.,
            e.high * 100.
        ),
        None => "暂不估计正确率。".into(),
    };
    rows.push(
        Row::new(
            "独立作答",
            format!("首答{}   ·   重做{}", r.first.label(), r.repeat.label()),
        )
        .note(estimate),
    );
    rows.push(Row::new(
        "间隔至少 24 小时",
        format!(
            "新材料{}   ·   原题重做{}",
            r.delayed_new.label(),
            r.delayed_same.label()
        ),
    ));
    rows.push(Row::new(
        "其他作答条件",
        format!(
            "使用帮助{}   ·   熟悉材料{}   ·   未声明{}",
            r.assisted.label(),
            r.familiar.label(),
            r.unknown.label()
        ),
    ));
    let b = r.breakdown;
    let confusion = |n: Option<u32>| {
        n.map(|n| format!("{n} 次"))
            .unwrap_or_else(|| "暂无记录".into())
    };
    rows.push(
        Row::new(
            "独立首答的判断依据",
            format!(
                "原文支持{}   ·   原文反驳{}   ·   信息不足{}",
                b.supported.label(),
                b.contradicted.label(),
                b.missing.label()
            ),
        )
        .note(format!(
            "将信息不足误判为反驳 {}   ·   将反驳误判为信息不足 {}",
            confusion(b.missing_as_false),
            confusion(b.false_as_missing)
        )),
    );
    if let Some(c) = r.comparison {
        let window = |label: &str, w: Window| {
            format!(
                "{label}   ·   新材料{}   ·   原题重做{}",
                w.first.label(),
                w.repeat.label()
            )
        };
        let before = window("建议前", c.before);
        let after = window("间隔 24 小时后", c.after);
        rows.push(
            Row::new("最近一次建议前后", format!("{before}\n{after}")).note(format!(
                "{} 起开卷计入后期对照，无法据此判断进步原因。",
                utc(&c.eligible_at)?
            )),
        );
    }
    Ok(List::new(summary, "", rows))
}
