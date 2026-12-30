//! AnkiConnect is opt-in. Browsing cards, formats or a preview is entirely local.
use crate::{
    study::project,
    workspace::{Action, List, PAGE, Route, Row},
};
use lexdistill_runtime::{
    anki::{self, Patch, push::Confirmation},
    review,
};
use lexdistill_storage::desktop::{
    card_formats::anki::Settings,
    cards::{Language, PageRequest},
    vocabulary::page::Counts,
};
use std::{path::Path, sync::Arc};

pub enum Command {
    Save(Settings, Patch),
    Probe(Settings),
    Send(Arc<Confirmation>),
}

impl Command {
    pub fn run(self, path: &Path, lang: Language) -> Result<(String, Option<Route>), String> {
        match self {
            Self::Save(previous, patch) => {
                let saved = anki::save_checked(path, patch, Some(&previous))?;
                Ok((
                    if saved.enabled {
                        "已启用本机推送，未发送卡片。"
                    } else {
                        "已停用 Anki 推送。"
                    }
                    .into(),
                    None,
                ))
            }
            Self::Probe(previous) => {
                let settings = anki::read_settings(path)?;
                if previous != settings {
                    return Err("设置已变化，请重新读取。".into());
                }
                if !settings.enabled {
                    return Err("请先启用并保存本机推送。".into());
                }
                let status = crate::on_worker(anki::status(settings))?;
                let version = status
                    .anki_version
                    .ok_or("无法连接本机 AnkiConnect v6，请检查 Anki、插件和保存的地址。")?;
                Ok((format!("连接成功 · AnkiConnect v{version}"), None))
            }
            Self::Send(note) => {
                let receipt = crate::on_worker(note.send(path.to_owned(), lang))?;
                Ok((
                    format!("已推送至 {}，笔记编号 {}。", note.deck, receipt.note_id),
                    Some(Route::AnkiCards),
                ))
            }
        }
    }
}

pub fn cards(path: &Path, lang: Language, index: usize) -> Result<List, String> {
    let page = review::review_page(
        path,
        PageRequest {
            language: lang,
            due_only: false,
            limit: PAGE as u32,
            offset: u32::try_from(index.saturating_mul(PAGE)).map_err(|_| "页码过大。")?,
        },
    )?;
    let total = page.total as usize;
    let mut rows = Vec::new();
    for raw in page.cards {
        let card: crate::study::Card = project(raw)?;
        rows.push(
            Row::new(card.front, card.back)
                .action("选择模板", Action::Open(Route::AnkiFormat(card.id))),
        );
    }
    let mut list = List::new(
        "选择当前语种的一张复习卡，核对模板与内容后再发送。",
        "暂无复习卡，可在本地复习中添加。",
        rows,
    );
    list.counts = Some(Counts {
        index,
        total,
        matching: total,
        collected: 0,
    });
    Ok(list)
}

pub fn preview(path: &Path, lang: Language, card: &str, format: &str) -> Result<List, String> {
    let note = Arc::new(Confirmation::preview(path, lang, card, format)?);
    let mut rows = vec![Row::new(&note.deck, &note.model).note(format!(
        "{} · {}",
        note.endpoint,
        note.tags.join("、")
    ))];
    for (name, html) in &note.fields {
        rows.push(Row::new(name, super::formats::plain_text(html)));
    }
    rows.push(
        Row::new(
            "确认推送到本机 Anki",
            "缺少牌组或笔记类型时将创建。不会覆盖同名模板，不含合成音频。",
        )
        .action("确认推送", Action::PushAnki(note)),
    );
    Ok(List::new(
        "以下为字段文本预览。推送将保留 HTML 格式。",
        "没有可发送的内容。",
        rows,
    ))
}
