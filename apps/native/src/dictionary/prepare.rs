//! Preparation runs on the background worker. Only a completed, uncancelled
//! download or selection can produce a write command for the current page.
use super::{Command, Input, LARGE, MAX, NETWORK, chinese, manifest};
use lexdistill_storage::desktop::{
    cards::Language, catalog::PrepareError, selected_file::with_file,
};
use std::{
    io::{Seek, Write},
    path::PathBuf,
    time::Duration,
};
use tokio::sync::{oneshot, watch};

#[derive(Clone, Copy)]
pub enum Progress {
    Connecting,
    Downloaded(u64, Option<u64>),
    Reading,
}

const ZH_LARGE: &str = "中文词典超过 320 MiB，请选择 Kaikki 中文版的 .jsonl.gz 原包。";
const TEMP: &str = "无法暂存词典，请检查临时目录和磁盘空间。";

pub enum Preparation {
    Original(Option<String>),
    Chinese([Option<String>; 3], Option<PathBuf>),
}

impl Preparation {
    pub fn run(
        self,
        lang: Language,
        mut stopped: oneshot::Receiver<()>,
        progress: watch::Sender<Progress>,
    ) -> Result<Option<Command>, String> {
        let cancelled = |rx: &mut oneshot::Receiver<()>| {
            !matches!(rx.try_recv(), Err(oneshot::error::TryRecvError::Empty))
        };
        if cancelled(&mut stopped) {
            return Ok(None);
        }
        match self {
            Self::Original(previous) => {
                let url = manifest(lang)?.url();
                let mut bytes = Vec::new();
                if !fetch(url, MAX as u64, LARGE, &mut bytes, &mut stopped, &progress)? {
                    return Ok(None);
                }
                Ok(Some(Command::Install(
                    lang,
                    previous,
                    Input::Download(bytes),
                )))
            }
            Self::Chinese(previous, path) => {
                let pack = if let Some(path) = path {
                    progress.send_replace(Progress::Reading);
                    with_file(&path, chinese::MAX_FILE as usize, ZH_LARGE, |file, _| {
                        chinese::Pack::read(file, || cancelled(&mut stopped))
                            .map_err(PrepareError::TextImport)
                    })
                    .map_err(|err| match err {
                        PrepareError::TextImport(msg) => msg,
                        _ => "无法读取中文词典。",
                    })?
                } else {
                    let mut file = tempfile::tempfile().map_err(|_| TEMP)?;
                    if !fetch(
                        chinese::URL,
                        chinese::MAX_FILE,
                        ZH_LARGE,
                        &mut file,
                        &mut stopped,
                        &progress,
                    )? {
                        return Ok(None);
                    }
                    progress.send_replace(Progress::Reading);
                    file.rewind().map_err(|_| TEMP)?;
                    chinese::Pack::read(file, || cancelled(&mut stopped))?
                };
                Ok(Some(Command::Chinese(lang, previous, Box::new(pack))))
            }
        }
    }
}

fn fetch(
    url: &str,
    limit: u64,
    large: &str,
    sink: &mut impl Write,
    stopped: &mut oneshot::Receiver<()>,
    progress: &watch::Sender<Progress>,
) -> Result<bool, String> {
    crate::on_worker(async {
        tokio::select! {
            biased;
            _ = stopped => Ok(false),
            received = download(url,limit,large,sink,progress) => received.map(|()|true),
        }
    })
}

async fn download(
    url: &str,
    limit: u64,
    large: &str,
    sink: &mut impl Write,
    progress: &watch::Sender<Progress>,
) -> Result<(), String> {
    let mut response = crate::updates::client()
        .https_only(true)
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(if limit > MAX as u64 {
            300
        } else {
            120
        }))
        .build()
        .map_err(|_| NETWORK)?
        .get(url)
        .send()
        .await
        .map_err(|_| NETWORK)?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(format!(
            "词典服务器返回 {}，可选择本机原包安装。",
            response.status().as_u16()
        ));
    }
    let total = response.content_length();
    if total.is_some_and(|n| n > limit) {
        return Err(large.into());
    }
    let mut remaining = limit;
    let mut reported = 0;
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        remaining = remaining.checked_sub(chunk.len() as u64).ok_or(large)?;
        sink.write_all(&chunk).map_err(|_| TEMP)?;
        let bytes = limit - remaining;
        if bytes - reported >= 1024 * 1024 || Some(bytes) == total {
            progress.send_replace(Progress::Downloaded(bytes, total));
            reported = bytes;
        }
    }
    Ok(())
}
