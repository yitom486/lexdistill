//! The PDF reader owns file I/O. Only the physical range and a structured proposal
//! are needed to map printed page numbers; heading evidence is checked before consent.
use super::*;
use crate::desktop::Error;

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Directory {
    Window {
        page_count: u32,
        bookmark: Option<u32>,
        selected: Option<[u32; 2]>,
    },
    Draft {
        page_count: u32,
        first: u32,
        last: u32,
        toc_end_page: u32,
        page_offset: Option<i64>,
        smart: bool,
        entries: Vec<DraftEntry>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DraftEntry {
    parent_index: Option<usize>,
    title: String,
    level: String,
    start_page: u32,
    end_page: Option<u32>,
}

fn window(
    pages: u32,
    bookmark: Option<u32>,
    selected: Option<[u32; 2]>,
) -> Result<[u32; 2], Error> {
    let [first, last] = match (selected, bookmark) {
        (Some(range), _) => range,
        (None, Some(page)) if (1..=pages).contains(&page) => [
            page.saturating_sub(2).max(1),
            page.saturating_add(4).min(pages),
        ],
        (None, None) => [1, pages.min(30)],
        _ => return Err(Error::Invalid),
    };
    if first == 0 || first > last || last > pages {
        return Err(Error::Invalid);
    }
    Ok([first, last])
}

fn review(reason: &str) -> Value {
    json!({"kind":"review","reason":reason})
}
fn mapped(
    mut entries: Vec<Entry>,
    tasks: &[plan::Task],
    end: u32,
    pages: u32,
    offset: i64,
) -> Value {
    let mut path: Vec<(String, Option<u32>)> = Vec::new();
    let shift = |n: u32| {
        i64::from(n)
            .checked_add(offset)
            .and_then(|x| u32::try_from(x).ok())
            .filter(|&x| x > end && x <= pages)
    };
    let invalid_pages = || review("目录与 PDF 页码不一致，请核对正文起始页。");
    for e in &mut entries {
        while let Some((id, _)) = path.last() {
            if Some(id) == e.parent_id.as_ref() {
                break;
            }
            path.pop();
        }
        let upper = path.last().and_then(|p| p.1);
        if e.parent_id.is_some() && path.is_empty()
            || upper.is_some_and(|limit| e.end_page.unwrap_or(e.start_page) > limit)
        {
            return review("父级目录与子项的顺序或页码冲突，请核对层级。");
        }
        path.push((e.id.clone(), e.end_page.or(upper)));
        let Some(start) = shift(e.start_page) else {
            return invalid_pages();
        };
        e.start_page = start;
        if let Some(n) = e.end_page {
            let Some(last) = shift(n) else {
                return invalid_pages();
            };
            e.end_page = Some(last);
        }
    }
    if tasks.len() < 2 || entries[tasks[0].root].start_page != end.saturating_add(1) {
        return review("无法用多个章节确认正文起点，请核对目录末页和正文首页。");
    }
    let mut roots = vec![];
    for (i, task) in tasks.iter().enumerate() {
        let last = tasks
            .get(i + 1)
            .map(|next| entries[next.root].start_page - 1)
            .unwrap_or(pages);
        let root = &entries[task.root];
        if root.start_page > last
            || root.end_page.is_some_and(|n| n != last)
            || task.rows.iter().any(|&j| {
                entries[j].start_page < root.start_page
                    || entries[j].end_page.unwrap_or(entries[j].start_page) > last
            })
        {
            return review("章节存在同页起点、范围重叠或空缺，请核对章节边界。");
        }
        roots.push(task.root);
        entries[task.root].end_page = Some(last);
    }
    json!({"kind":"mapped","entries":entries,"roots":roots})
}

impl Catalog {
    pub(in crate::desktop) fn directory(
        &self,
        _path: &Path,
        user: &str,
        query: Directory,
        _ms: i64,
    ) -> Result<Value, PrepareError> {
        let data = match query {
            Directory::Window {
                page_count,
                bookmark,
                selected,
            } => {
                let [first, last] = window(page_count, bookmark, selected)?;
                json!({"kind":"window","pageCount":page_count,"first":first,"last":last})
            }
            Directory::Draft {
                page_count,
                first,
                last,
                toc_end_page,
                page_offset,
                smart,
                entries,
            } => {
                window(page_count, None, Some([first, last]))?;
                if !(first..=last).contains(&toc_end_page) {
                    return Err(Error::Invalid.into());
                }
                let count = entries.len();
                let mut printed = Vec::with_capacity(count);
                for (i, e) in entries.into_iter().enumerate() {
                    if e.parent_index.is_some_and(|n| n >= count || n == i) {
                        return Err(Error::Invalid.into());
                    }
                    printed.push(Entry {
                        id: format!("toc-{}", i + 1),
                        parent_id: e.parent_index.map(|n| format!("toc-{}", n + 1)),
                        title: e.title.trim().into(),
                        level: e.level,
                        start_page: e.start_page,
                        end_page: e.end_page,
                    });
                }
                if printed
                    .windows(2)
                    .any(|pair| pair[0].start_page > pair[1].start_page)
                {
                    return Err(Error::Invalid.into());
                }
                let (_, tasks) = plan::prepare(printed.clone(), &[]).map_err(|_| Error::Invalid)?;
                let mapping = smart.then(|| {
                    mapped(
                        printed.clone(),
                        &tasks,
                        toc_end_page,
                        page_count,
                        page_offset.unwrap_or(i64::from(toc_end_page)),
                    )
                });
                json!({"kind":"draft","tocEndPage":toc_end_page,"entries":printed,"mapping":mapping})
            }
        };
        Ok(json!({"operation":"studyDirectory","userId":user,"data":data}))
    }
}
