//! Resolve only complete, explicit requests against the current local profile.
use super::drill::number;
use super::*;
use crate::{
    books,
    plan::{
        self, Block,
        templates::{self, Schedule},
    },
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Command {
    Create {
        name: String,
        schedule: Schedule,
        blocks: Vec<(&'static str, usize)>,
    },
    Adjust {
        schedule: Schedule,
        blocks: Vec<(&'static str, usize)>,
    },
    Start(String),
    Resume,
    Assemble,
    Book(String, Option<usize>),
    Import,
}

pub struct Change {
    pub label: &'static str,
    pub action: Action,
}

fn change(title: String, reason: String, label: &'static str, action: Action) -> Choice {
    Choice {
        title,
        reason,
        target: Target::Change(Box::new(Change { label, action })),
    }
}

fn named(text: &str, open: char, close: char) -> Option<(&str, &str)> {
    let (name, rest) = text.strip_prefix(open)?.split_once(close)?;
    let name = name.trim();
    (!name.is_empty() && !name.contains(open)).then_some((name, rest.trim()))
}

fn schedule(text: &str) -> Option<Schedule> {
    if matches!(text, "每天" | "每日") {
        return Some(Schedule::Daily);
    }
    let mut weekdays = vec![];
    for day in text.strip_prefix("每周")?.split('、') {
        let day = day.trim();
        let day = day.strip_prefix('周').unwrap_or(day);
        let index = templates::DAYS
            .iter()
            .position(|label| label.strip_prefix('周') == Some(day))?;
        if weekdays.contains(&index) {
            return None;
        }
        weekdays.push(index);
    }
    Some(Schedule::Weekly { weekdays })
}

fn block(text: &str) -> Option<(&'static str, usize)> {
    let text = text.trim();
    let (kind, count) = templates::KINDS
        .iter()
        .find_map(|(k, label)| text.strip_prefix(label).map(|n| (*k, n.trim())))?;
    let count = count
        .strip_suffix(['道', '题', '篇', '个', '张'])
        .unwrap_or(count)
        .trim_end();
    Some((kind, number(count)? as usize))
}

fn parse_blocks(text: &str) -> Option<Vec<(&'static str, usize)>> {
    text.split(['，', ',', '、']).map(block).collect()
}
impl Command {
    pub(super) fn parse(text: &str) -> Option<Self> {
        match text {
            "继续上次练习" | "继续未完成的练习" => return Some(Self::Resume),
            "给上次练习组题" | "为上次练习组题" => return Some(Self::Assemble),
            "导入教材" => return Some(Self::Import),
            _ => {}
        }
        if let Some(rest) = text.strip_prefix("打开教材") {
            let (title, rest) = named(rest.trim(), '《', '》')?;
            let section = if rest.is_empty() {
                None
            } else {
                let n = rest.strip_prefix('第')?.strip_suffix('节')?.trim();
                Some(number(n)? as usize)
            };
            return Some(Self::Book(title.into(), section));
        }
        if let Some(rest) = text.strip_prefix('按') {
            let (name, tail) = named(rest.trim(), '「', '」')?;
            return (tail == "开始练习").then(|| Self::Start(name.into()));
        }
        if let Some(items) = text.strip_prefix("调整周计划：") {
            let (days, items) = items.split_once(['，', ','])?;
            let schedule = schedule(days.trim())?;
            if !matches!(schedule, Schedule::Weekly { .. }) {
                return None;
            }
            return Some(Self::Adjust {
                schedule,
                blocks: parse_blocks(items)?,
            });
        }
        let rest = text
            .strip_prefix("创建")
            .or_else(|| text.strip_prefix("新建"))?
            .trim();
        let (daily, rest) = if let Some(t) = rest.strip_prefix("每日练习计划") {
            (true, t)
        } else {
            (false, rest.strip_prefix("练习计划")?)
        };
        let rest = rest.trim();
        let (name, rest) = if rest.starts_with('「') {
            let (n, r) = named(rest, '「', '」')?;
            (Some(n), r)
        } else {
            (None, rest)
        };
        let rest = rest.strip_prefix(['：', ':'])?.trim();
        let (schedule, rest) = if daily {
            (Schedule::Daily, rest)
        } else {
            let (days, items) = rest.split_once(['，', ','])?;
            (schedule(days.trim())?, items)
        };
        let blocks = parse_blocks(rest)?;
        let name = name
            .map(str::to_owned)
            .unwrap_or_else(|| format!("{}练习", schedule.label()));
        Some(Self::Create {
            name,
            schedule,
            blocks,
        })
    }

    pub(super) fn choices(&self, path: &Path, lang: Language) -> Result<Vec<Choice>, String> {
        let choice = match self {
            Self::Adjust { schedule, blocks } => {
                return Ok(templates::adjustments(path, lang, schedule, blocks)?
                    .into_iter()
                    .map(|item| {
                        change(
                            format!("调整「{}」", item.name),
                            item.comparison,
                            "确认调整计划",
                            item.action,
                        )
                    })
                    .collect());
            }
            Self::Create {
                name,
                schedule,
                blocks,
            } => {
                let mut draft = templates::open(path, lang, None)?;
                draft.body.name = name.clone();
                draft.body.schedule = schedule.clone();
                draft.body.blocks = blocks
                    .iter()
                    .map(|(k, n)| {
                        let mut b = Block::new(k);
                        b.count = *n;
                        b
                    })
                    .collect();
                change(
                    format!("新建练习计划「{name}」"),
                    format!(
                        "{} · {}\n保存并启用模板，到期显示在计划中。不会自动组题。",
                        schedule.label(),
                        plan::describe(&draft.body.blocks)
                    ),
                    "确认保存计划",
                    templates::Edit::create_named(draft, path, lang)?,
                )
            }
            Self::Start(name) => {
                let (t, command) = plan::named_template(path, lang, name)?
                    .ok_or("当前语种没有这个练习计划，请核对名称。")?;
                if !t.enabled {
                    return Err("这个计划已停用，请在练习计划中启用。".into());
                }
                change(
                    format!("按「{name}」开始练习"),
                    format!(
                        "{}\n创建一次新练习，稍后可在本机组题。",
                        plan::describe(&t.blocks)
                    ),
                    "确认创建练习",
                    Action::Run(command),
                )
            }
            Self::Resume | Self::Assemble => {
                let (id, started) = plan::latest_active(path, lang)?;
                if matches!(self, Self::Resume) {
                    Choice::page("继续最近一次未完成的练习", started, Route::Run(id))
                } else {
                    let list = plan::detail(path, lang, &id)?;
                    let action = list
                        .rows
                        .into_iter()
                        .flat_map(|r| r.actions)
                        .map(|(_, a)| a)
                        .find(|a| matches!(a, Action::Run(plan::Command::Assemble(_))))
                        .ok_or("这次练习已组题或状态已变化，请打开练习查看。")?;
                    change(
                        "为最近一次练习组题".into(),
                        format!(
                            "{started}\n{}\n只使用本机可用题目，题量以实际为准。",
                            list.description
                        ),
                        "确认本机组题",
                        action,
                    )
                }
            }
            Self::Import => {
                Choice::page("导入教材", "打开导入页，由你选择材料。", Route::ImportText)
            }
            Self::Book(name, section) => {
                let shelf = books::shelf(path, lang)?;
                let mut found = shelf.rows.into_iter().filter(|r| r.title == *name);
                let row = found
                    .next()
                    .ok_or("当前语种的书架没有这本教材，请核对书名。")?;
                if found.next().is_some() {
                    return Err("有多本同名教材，请从书架选择。".into());
                }
                let Some((_, Action::Open(Route::Directory(book)))) =
                    row.actions.into_iter().next()
                else {
                    return Err("教材目录不可用。".into());
                };
                if let Some(n) = section {
                    let entry = books::directory(path, lang, &book)?
                        .rows
                        .into_iter()
                        .nth(n - 1)
                        .ok_or("未找到这一节，请核对教材目录。")?;
                    let Some((_, Action::Open(route))) = entry.actions.into_iter().next() else {
                        return Err("章节不可用。".into());
                    };
                    Choice::page(entry.title, format!("《{name}》 · 第 {n} 节"), route)
                } else {
                    Choice::page(row.title, row.detail, Route::Directory(book))
                }
            }
        };
        Ok(vec![choice])
    }
}
