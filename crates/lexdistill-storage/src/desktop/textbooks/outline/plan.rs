//! Plan extraction roots and infer page boundaries in the same order as document-model.
use super::{Entry, PrepareError, invalid};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

pub(super) struct Plan {
    pub entries: Vec<Entry>,
    pub chapters: Vec<Value>,
    pub lessons: usize,
    pub min: u32,
    pub max: u32,
}

// Match before planning: an ID change must also be applied to every child reference.
fn reuse(entries: &mut [Entry], old: &[Value]) -> Result<(), PrepareError> {
    let mut keys = HashMap::<(&str, u32), HashSet<&str>>::new();
    for chapter in old {
        let saved = chapter["tocEntries"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_else(|| std::slice::from_ref(chapter));
        for row in saved {
            if let (Some(title), Some(page), Some(id)) = (
                row["title"].as_str(),
                row["startPage"].as_u64(),
                row["id"].as_str(),
            ) {
                keys.entry((title.trim(), u32::try_from(page).map_err(|_| invalid())?))
                    .or_default()
                    .insert(id);
            }
        }
    }
    let mut ids = HashMap::new();
    let mut used = HashSet::new();
    for e in entries.iter_mut() {
        e.title = e.title.trim().to_owned();
        if e.id.trim().is_empty()
            || e.title.is_empty()
            || e.start_page == 0
            || e.end_page.is_some_and(|end| end < e.start_page)
        {
            return Err(invalid());
        }
        let new = match keys.get(&(e.title.as_str(), e.start_page)) {
            Some(matches) if matches.len() == 1 => {
                (*matches.iter().next().ok_or_else(invalid)?).to_owned()
            }
            Some(matches) if !matches.contains(e.id.as_str()) => {
                return Err(PrepareError::Outline(
                    "同页存在多个同名条目，无法确认原章节，请核对目录。",
                ));
            }
            _ => e.id.clone(),
        };
        if !used.insert(new.clone()) || ids.insert(e.id.clone(), new).is_some() {
            return Err(invalid());
        }
    }
    for e in entries {
        e.id = ids[&e.id].clone();
        if let Some(parent) = &e.parent_id {
            e.parent_id = Some(ids.get(parent).ok_or_else(invalid)?.clone());
        }
    }
    Ok(())
}

#[derive(serde::Serialize)]
pub(super) struct Task {
    pub(super) root: usize,
    ancestors: Vec<usize>,
    pub(super) rows: Vec<usize>,
}

fn tasks(entries: &[Entry]) -> Result<Vec<Task>, PrepareError> {
    let indices = entries
        .iter()
        .enumerate()
        .map(|(i, e)| (e.id.as_str(), i))
        .collect::<HashMap<_, _>>();
    let mut children = vec![Vec::new(); entries.len()];
    let mut top = Vec::new();
    for (i, e) in entries.iter().enumerate() {
        if let Some(p) = &e.parent_id {
            children[indices[p.as_str()]].push(i)
        } else {
            top.push(i)
        }
    }
    let mut tasks = Vec::new();
    let mut ancestors = HashSet::new();
    let mut roots = Vec::new();
    for i in top {
        if entries[i].level == "unit" && !children[i].is_empty() {
            for &c in &children[i] {
                roots.push((c, vec![i]));
            }
        } else {
            roots.push((i, vec![]))
        }
    }
    for (i, mut path) in roots {
        if entries[i].level == "chapter" && children[i].iter().any(|&c| entries[c].is_lesson()) {
            path.push(i);
            for &c in &children[i] {
                if !entries[c].is_lesson() && entries[c].level != "section" {
                    return Err(invalid());
                }
                tasks.push(Task {
                    root: c,
                    ancestors: path.clone(),
                    rows: vec![],
                });
            }
        } else {
            tasks.push(Task {
                root: i,
                ancestors: path,
                rows: vec![],
            });
        }
    }
    let mut owner = vec![None; entries.len()];
    for (i, task) in tasks.iter().enumerate() {
        ancestors.extend(task.ancestors.iter().copied());
        let mut stack = vec![task.root];
        while let Some(n) = stack.pop() {
            if owner[n].replace(i).is_some() {
                return Err(invalid());
            }
            stack.extend_from_slice(&children[n]);
        }
    }
    // Disconnected cycles have no root. Reject them instead of dropping entries.
    for (n, task) in owner.into_iter().enumerate() {
        if let Some(i) = task {
            tasks[i].rows.push(n)
        } else if !ancestors.contains(&n) {
            return Err(invalid());
        }
    }
    if tasks.is_empty()
        || tasks
            .windows(2)
            .any(|p| entries[p[0].root].start_page > entries[p[1].root].start_page)
    {
        return Err(invalid());
    }
    Ok(tasks)
}

pub(super) fn prepare(
    mut entries: Vec<Entry>,
    old: &[Value],
) -> Result<(Vec<Entry>, Vec<Task>), PrepareError> {
    if entries.iter().any(|e| {
        !matches!(
            e.level.as_str(),
            "chapter" | "unit" | "section" | "lesson" | "session"
        )
    }) {
        return Err(invalid());
    }
    reuse(&mut entries, old)?;
    let tasks = tasks(&entries)?;
    let mut siblings = HashMap::new();
    let mut next = vec![None; entries.len()];
    let mut ends = vec![None; entries.len()];
    for (i, e) in entries.iter().enumerate().rev() {
        next[i] = siblings.insert(e.parent_id.as_deref(), e.start_page);
        ends[i] = e.end_page;
    }
    for (i, task) in tasks.iter().enumerate() {
        let root = &entries[task.root];
        let boundary = tasks.get(i + 1).map(|t| entries[t.root].start_page);
        for &j in &task.ancestors {
            ends[j] = entries[j]
                .end_page
                .or_else(|| next[j].map(|p| p - 1).or(root.end_page));
        }
        for &j in &task.rows {
            if task.root == j && boundary.is_some() {
                ends[j] = boundary.map(|p| p - 1);
            } else if ends[j].is_none() {
                ends[j] = next[j].or(boundary).map(|p| p - 1).or(root.end_page);
            }
        }
    }
    for (e, end) in entries.iter_mut().zip(ends) {
        e.end_page = end.map(|n| n.max(e.start_page))
    }
    Ok((entries, tasks))
}

pub(super) fn plan(entries: Vec<Entry>, old: &[Value]) -> Result<Plan, PrepareError> {
    let (entries, tasks) = prepare(entries, old)?;
    let previous = old
        .iter()
        .filter_map(|c| Some((c["id"].as_str()?, c["status"].as_str()?)))
        .collect::<HashMap<_, _>>();
    let mut plan = Plan {
        entries,
        chapters: vec![],
        lessons: 0,
        min: u32::MAX,
        max: 0,
    };
    for task in tasks {
        let root = &plan.entries[task.root];
        let status = previous.get(root.id.as_str()).copied().unwrap_or("pending");
        let kind = if root.is_lesson() {
            plan.lessons += 1;
            "lesson"
        } else {
            "section"
        };
        plan.min = plan.min.min(root.start_page);
        plan.max = plan.max.max(root.end_page.unwrap_or(root.start_page));
        let toc = task
            .ancestors
            .iter()
            .chain(&task.rows)
            .map(|&n| &plan.entries[n])
            .collect::<Vec<_>>();
        plan.chapters.push(
            json!({"id":root.id,"title":root.title,"order":plan.chapters.len()+1,"kind":kind,
            "startPage":root.start_page,"endPage":root.end_page,"tocEntries":toc,"status":status}),
        );
    }
    if plan.lessons == 0 {
        plan.lessons = plan.chapters.len()
    }
    Ok(plan)
}
