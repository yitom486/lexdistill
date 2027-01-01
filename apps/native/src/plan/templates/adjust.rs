//! Compare a suggested workload with local snapshots. The proposal can supply
//! only days, kinds and counts. Identity and existing settings stay local.
use super::*;

pub(crate) struct Adjustment {
    pub name: String,
    pub comparison: String,
    pub action: Action,
}

fn describe_plan(t: &Template) -> String {
    format!("{} · {}", t.schedule.label(), describe(&t.blocks))
}

fn revise(t: &mut Template, schedule: &Schedule, blocks: &[(&str, usize)]) -> bool {
    // Match repeated kinds in original order, preserving their opaque filters.
    let mut remaining = std::mem::take(&mut t.blocks);
    for &(kind, count) in blocks {
        let mut block = if let Some(index) = remaining.iter().position(|b| b.kind == kind) {
            remaining.remove(index)
        } else {
            Block::new(kind)
        };
        block.count = count;
        t.blocks.push(block);
    }
    // Never silently remove a block carrying custom settings.
    if remaining.iter().any(|b| {
        b.difficulty.is_some()
            || b.title.is_some()
            || !b.other.is_empty()
            || !KINDS.iter().any(|(key, _)| *key == b.kind)
            || b.grading_mode != Block::default_grading(&b.kind)
    }) {
        return false;
    }
    t.schedule = schedule.clone();
    true
}

pub(crate) fn adjustments(
    path: &Path,
    lang: Language,
    schedule: &Schedule,
    blocks: &[(&str, usize)],
) -> Result<Vec<Adjustment>, String> {
    let list: Vec<Value> = checked(api::practice_templates(path, lang)?, lang)?;
    let mut names = std::collections::HashSet::new();
    let mut choices = vec![];
    let mut skipped = false;
    for raw in list {
        let mut t: Template = project(&raw)?;
        if !t.enabled {
            continue;
        }
        if !names.insert(t.name.trim().to_owned()) {
            return Err("有同名的已启用计划，请在模板管理中改名后再对比。".into());
        }
        let before = describe_plan(&t);
        if !revise(&mut t, schedule, blocks) {
            skipped = true;
            continue;
        }
        let after = describe_plan(&t);
        if before == after {
            continue;
        }
        let name = t.name.clone();
        let draft = Draft {
            lang,
            body: t,
            previous: Some(Arc::new(raw)),
        };
        draft.validate(lang)?;
        choices.push(Adjustment {
            name,
            comparison: format!(
                "原计划  {before}\n调整后  {after}\n仅影响后续练习，已开始的练习保持原样。"
            ),
            action: Edit::save(draft),
        });
    }
    if choices.is_empty() {
        return Err(if skipped {
            "调整会移除自定义题组，请到模板管理中手动修改。"
        } else if names.is_empty() {
            "当前语种没有已启用的计划。可返回草案新建。"
        } else {
            "已启用的计划与建议一致，无需修改。"
        }
        .into());
    }
    if skipped {
        for item in &mut choices {
            item.comparison.push_str("\n已跳过会移除自定义题组的计划。");
        }
    }
    Ok(choices)
}
