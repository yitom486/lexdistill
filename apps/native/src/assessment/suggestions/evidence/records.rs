use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Attempt {
    skill_id: String,
    source: String,
    day: String,
    task: Option<Task>,
    target: Option<Position>,
    seen: String,
    assistance: String,
    grading: String,
    correct: Option<u32>,
    total: u32,
    writing: Option<Writing>,
    new_material: Option<bool>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Writing {
    score: u32,
    model_id: String,
}

impl Attempt {
    fn row(self, page: Page) -> Result<Row, String> {
        let grade = match (self.grading.as_str(), self.correct) {
            ("key", Some(n)) if n <= self.total && self.total > 0 => {
                format!("客观判分 · 答对 {n} / {}", self.total)
            }
            ("model", Some(n)) if n <= self.total => {
                format!("模型批改 · 答对 {n} / {}", self.total)
            }
            ("model", None) => match self.writing {
                Some(w) if w.score <= 100 => format!("模型批改 · {} 分 · {}", w.score, w.model_id),
                None => "模型批改".into(),
                _ => return Err("无法核对批改分数。".into()),
            },
            ("self", None) => "自评".into(),
            ("ungraded", None) => "待批改".into(),
            ("grading-failed", None) => "批改失败".into(),
            ("unknown", Some(n)) if n <= self.total => {
                format!("判分来源未知 · 答对 {n} / {}", self.total)
            }
            _ => return Err("无法核对判分结果。".into()),
        };
        let assistance = match self.assistance.as_str() {
            "declared-solo" => "独立作答",
            "assisted" => "使用帮助",
            "feedback" => "已看反馈",
            "unknown" => "未声明",
            _ => return Err("无法核对作答条件。".into()),
        };
        let seen = match self.seen.as_str() {
            "first-recorded" => "首次记录",
            "repeat" => "重做",
            "unknown" => "首答状态未知",
            _ => return Err("无法核对首次记录。".into()),
        };
        let material = match self.new_material {
            Some(true) => " · 新材料",
            Some(false) => " · 已见材料",
            None => "",
        };
        let row = Row::new(
            format!("{}   ·   {}", skill(&self.skill_id), grade),
            format!(
                "{}   ·   {assistance}   ·   {seen}{material}",
                source(&self.source, self.task.as_ref())?
            ),
        );
        Ok(if let Some(target) = self.target {
            row.note(format!(
                "{} UTC   ·   原卷第 {} 题",
                self.day,
                target.ordinal + 1
            ))
            .action("核对原题", target.link(page))
        } else {
            row.note(format!("{} UTC", self.day))
        })
    }
}

// The existing history endpoint returns a page of entries plus all groups.
// Consume the requested projection by value, without cloning the other half.
fn history(path: &Path, lang: Language, offset: u32) -> Result<serde_json::Value, String> {
    let mut report = api::practice_history(path, lang, offset)?;
    let data = &report["data"];
    if report["offset"] != offset
        || data["userId"] != OWNER
        || data["language"] != serde_json::json!(lang)
        || data["algorithmId"] != "practice-history"
    {
        return Err("作答记录与当前档案或页码不符，请刷新。".into());
    }
    Ok(report["data"].take())
}

pub(super) fn attempts(
    path: &Path,
    lang: Language,
    index: usize,
    page: Page,
) -> Result<List, String> {
    #[derive(Deserialize)]
    struct History {
        observations: usize,
        entries: Vec<Attempt>,
    }
    let offset = index
        .checked_mul(PRACTICE_PAGE_SIZE)
        .and_then(|n| u32::try_from(n).ok())
        .ok_or("记录页码超出范围。")?;
    let data: History = serde_json::from_value(history(path, lang, offset)?)
        .map_err(|_| "作答记录不完整，请刷新。")?;
    let total = data.observations;
    if data.entries.len()
        != total
            .saturating_sub(offset as usize)
            .min(PRACTICE_PAGE_SIZE)
    {
        return Err("作答页记录数量不符，请刷新。".into());
    }
    if index > 0 && data.entries.is_empty() {
        return page.at(0).ok_or("无法返回首页。")?.load(path, lang);
    }
    let rows = data
        .entries
        .into_iter()
        .map(|e| e.row(page))
        .collect::<Result<Vec<_>, _>>()?;
    let mut list = List::new(
        format!("共 {total} 条记录。首次记录只表示本机首次收录，一条记录可能包含多道题。"),
        "当前语种还没有作答记录。未练习的能力保持未知。",
        rows,
    );
    list.page_size = PRACTICE_PAGE_SIZE;
    list.counts = Some(Counts {
        total,
        matching: total,
        collected: 0,
        index,
    });
    Ok(list)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    source: String,
    skill_id: String,
    latest_day: String,
    task: Option<Task>,
    conditions: Option<Conditions>,
    first_recorded: Score,
    repeated: Score,
    uncertain: Score,
    #[serde(rename = "self")]
    self_count: u32,
    model: u32,
    ungraded: u32,
    failed: u32,
}
impl Summary {
    fn row(self) -> Result<Row, String> {
        let mut detail = match self.conditions {
            Some(c) => scores(c.parts())?,
            None => scores([
                ("首次记录", &self.first_recorded),
                ("重做", &self.repeated),
                ("条件未明", &self.uncertain),
            ])?,
        };
        for (name, n) in [
            ("自评", self.self_count),
            ("模型批改", self.model),
            ("待批改", self.ungraded),
            ("批改失败", self.failed),
        ] {
            if n > 0 {
                detail.push(format!("{name} {n} 次"));
            }
        }
        Ok(Row::new(
            format!(
                "{}   ·   {}",
                skill(&self.skill_id),
                source(&self.source, self.task.as_ref())?
            ),
            detail.join("   ·   "),
        )
        .note(format!("最近作答   {} UTC", self.latest_day)))
    }
}

pub(super) fn totals(path: &Path, lang: Language) -> Result<List, String> {
    #[derive(Deserialize)]
    struct History {
        groups: Vec<Summary>,
    }
    let data: History =
        serde_json::from_value(history(path, lang, 0)?).map_err(|_| "分组记录不完整，请刷新。")?;
    let rows = data
        .groups
        .into_iter()
        .map(Summary::row)
        .collect::<Result<Vec<_>, _>>()?;
    Ok(List::new(
        "按来源和考点分别统计。自评与模型批改单独列出，不折算成正确率。",
        "当前语种还没有作答记录。",
        rows,
    ))
}
