//! Parse only bytes supplied by the host, outside the UI process and SQLite transaction.
use lexdistill_storage::desktop::textbooks::{DocumentImport, PdfFailure};
use std::{io::Read, process::Stdio, time::Duration};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

type Pages = Result<Vec<String>, PdfFailure>;
const OUTPUT_LIMIT: u64 = 12 * 1024 * 1024;

pub fn run_if_requested() -> Option<bool> {
    let mode = std::env::args_os().nth(1)?;
    match mode.to_str()? {
        "--pdf-render-stdio" => Some(worker(true)),
        "--pdf-text-stdio" => Some(worker(false)),
        _ => None,
    }
}

fn worker(render: bool) -> bool {
    let mut bytes = Vec::new();
    if std::io::stdin()
        .lock()
        .take(DocumentImport::PDF_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .is_err()
    {
        return false;
    }
    let result = if render {
        let mut args = std::env::args_os().skip(2);
        let mut next = || args.next()?.to_str()?.parse::<u32>().ok();
        let (Some(first), Some(last)) = (next(), next()) else {
            return false;
        };
        crate::scan::render(bytes, first, last)
    } else {
        DocumentImport::extract_pdf(&bytes)
    };
    serde_json::to_writer(std::io::stdout().lock(), &result).is_ok()
}

pub async fn parse(
    bytes: &[u8],
    range: Option<(u32, u32)>,
    mut cancelled: tokio::sync::watch::Receiver<bool>,
) -> Pages {
    if *cancelled.borrow() {
        return Err(PdfFailure::Worker);
    }
    let mut cmd =
        tokio::process::Command::new(std::env::current_exe().map_err(|_| PdfFailure::Worker)?);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    if let Some((first, last)) = range {
        cmd.arg("--pdf-render-stdio")
            .arg(first.to_string())
            .arg(last.to_string());
    } else {
        cmd.arg("--pdf-text-stdio");
    }
    let mut child = cmd
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| PdfFailure::Worker)?;
    let work = async {
        let mut input = child.stdin.take().ok_or(PdfFailure::Worker)?;
        input
            .write_all(bytes)
            .await
            .map_err(|_| PdfFailure::Worker)?;
        drop(input);
        let mut out = Vec::new();
        child
            .stdout
            .take()
            .ok_or(PdfFailure::Worker)?
            .take(OUTPUT_LIMIT + 1)
            .read_to_end(&mut out)
            .await
            .map_err(|_| PdfFailure::Worker)?;
        if out.len() as u64 > OUTPUT_LIMIT {
            return Err(PdfFailure::Large);
        }
        if !child
            .wait()
            .await
            .map_err(|_| PdfFailure::Worker)?
            .success()
        {
            return Err(PdfFailure::Worker);
        }
        serde_json::from_slice::<Pages>(&out).map_err(|_| PdfFailure::Worker)?
    };
    let result = tokio::select! {
        _=cancelled.changed()=>Err(PdfFailure::Worker),
        outcome=tokio::time::timeout(Duration::from_secs(30),work)=>outcome.unwrap_or(Err(PdfFailure::Timeout)),
    };
    if child.id().is_some() {
        child.kill().await.map_err(|_| PdfFailure::Worker)?;
    }
    result
}
