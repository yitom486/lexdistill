//! Check the chosen or pasted PDF in the host. Neither bytes nor hashes cross IPC.
use crate::learning_db_path;
use lexdistill_runtime::{catalog, now, OWNER};
use lexdistill_storage::desktop::{catalog::PrepareError, textbooks::Outline};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, VecDeque},
    fs::{self, File},
    io::Read,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, State};
use uuid::Uuid;

const MAX_BYTES: u64 = 500 * 1024 * 1024;
const UNREADABLE: &str = "无法读取本地 PDF，请检查文件路径和读取权限。";
const CANCELLED: &str = "已取消教材检测。";
const BUSY: &str = "教材检测正在进行，请稍后再试。";

fn fingerprint(raw: &str, cancelled: &AtomicBool) -> Result<String, &'static str> {
    let raw = raw.trim();
    let name = raw
        .strip_prefix('"')
        .and_then(|p| p.strip_suffix('"'))
        .or_else(|| raw.strip_prefix('\'').and_then(|p| p.strip_suffix('\'')))
        .unwrap_or(raw)
        .trim();
    let path = Path::new(name);
    if !path.is_absolute()
        || !path
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("pdf"))
    {
        return Err("请选择本地 PDF 文件，或填写完整的 PDF 绝对路径。");
    }
    let start = Instant::now();
    let check = || {
        if cancelled.load(Ordering::Relaxed) {
            return Err(CANCELLED);
        }
        if start.elapsed() >= Duration::from_secs(60) {
            return Err("读取 PDF 超时，请检查文件后重试。");
        }
        Ok(())
    };
    check()?;
    if !fs::metadata(path).is_ok_and(|m| m.is_file()) {
        return Err(UNREADABLE);
    }
    let mut file = File::open(path).map_err(|_| UNREADABLE)?;
    let meta = file.metadata().map_err(|_| UNREADABLE)?;
    if !meta.is_file() || !(1..=MAX_BYTES).contains(&meta.len()) {
        return Err("请选择非空的 PDF 文件，本地读取上限为 500 MB。");
    }
    let mut header = [0u8; 5];
    if file.read_exact(&mut header).is_err() || &header != b"%PDF-" {
        return Err("文件头不是合法 PDF，请检查文件是否损坏。");
    }
    let mut digest = Sha256::new();
    digest.update(header);
    let mut buf = vec![0; 64 * 1024];
    let mut bytes = header.len() as u64;
    loop {
        check()?;
        let n = file.read(&mut buf).map_err(|_| UNREADABLE)?;
        if n == 0 {
            break;
        }
        bytes += n as u64;
        if bytes > meta.len() {
            return Err("检测期间文件发生变化，请重新选择。");
        }
        digest.update(&buf[..n]);
    }
    let after = fs::metadata(path).map_err(|_| UNREADABLE)?;
    if bytes != meta.len() || after.len() != bytes || after.modified().ok() != meta.modified().ok()
    {
        return Err("检测期间文件发生变化，请重新选择。");
    }
    Ok(format!("{:x}", digest.finalize()))
}

#[derive(Default)]
pub struct Inspections {
    running: Mutex<HashMap<Uuid, Arc<AtomicBool>>>,
    checked: Mutex<VecDeque<(Uuid, CheckedPdf)>>,
}

#[derive(Clone)]
struct CheckedPdf {
    file_path: String,
    hash: String,
    updated_at: Option<String>,
}

#[tauri::command]
pub fn local_cancel_textbook_inspection(state: State<'_, Inspections>, request_id: String) {
    if let Ok(id) = Uuid::parse_str(&request_id) {
        if let Ok(active) = state.running.lock() {
            if let Some(flag) = active.get(&id) {
                flag.store(true, Ordering::Relaxed);
            }
        }
    }
}

#[tauri::command]
pub async fn local_inspect_textbook(
    app: AppHandle,
    state: State<'_, Inspections>,
    request_id: String,
    file_path: String,
) -> Result<serde_json::Value, String> {
    let path = learning_db_path(&app)?;
    let id = Uuid::parse_str(&request_id).map_err(|_| "教材检测编号无效。")?;
    let cancelled = Arc::new(AtomicBool::new(false));
    {
        let mut active = state.running.lock().map_err(|_| BUSY)?;
        if active.len() >= 4 || active.contains_key(&id) {
            return Err(BUSY.to_owned());
        }
        active.insert(id, cancelled.clone());
    }
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
        let hash = fingerprint(&file_path, &cancelled)?;
        let data = catalog()?
            .inspect_textbook(&path, OWNER, &hash)
            .map_err(|e| match e {
                PrepareError::Version => "学习库版本不匹配，请先以完整模式打开。",
                _ => "无法核对已保存的教材，请检查本机学习库后重试。",
            })?;
        if cancelled.load(Ordering::Relaxed) {
            return Err(CANCELLED.to_owned());
        }
        let checked = CheckedPdf {
            file_path,
            hash,
            updated_at: data["matchedDocument"]["updatedAt"]
                .as_str()
                .map(str::to_owned),
        };
        Ok((checked, data))
    })
    .await;
    state.running.lock().map_err(|_| BUSY)?.remove(&id);
    let (checked, data) = result.map_err(|_| "教材检测异常结束。".to_owned())??;
    let mut recent = state.checked.lock().map_err(|_| BUSY)?;
    // Only the inspection ID leaves the host. Keep a bounded window for open dialogs.
    if recent.len() >= 16 {
        recent.pop_front();
    }
    recent.push_back((id, checked));
    Ok(serde_json::json!({"userId":OWNER,"requestId":request_id,"data":data}))
}

const RECHECK: &str = "教材检测已失效或文件已变化，请重新检测后再保存。";

fn save_confirmed(
    path: &Path,
    log: Option<&Path>,
    checked: &CheckedPdf,
    mut request: Outline,
) -> Result<serde_json::Value, String> {
    if request.file_path != checked.file_path
        || fingerprint(&request.file_path, &AtomicBool::new(false))? != checked.hash
    {
        return Err(RECHECK.to_owned());
    }
    request.expected_updated_at = checked.updated_at.clone();
    let catalog = catalog()?;
    let ms = now()?;
    let data = catalog
        .save_outline(
            path,
            OWNER,
            &checked.hash,
            &Uuid::new_v4().to_string(),
            &request,
            ms,
        )
        .map_err(|err| match err {
            PrepareError::Outline(message) => message,
            PrepareError::Version => "学习库版本不匹配，请先以完整模式打开。",
            _ => "教材目录保存失败，请核对学习库后重试。",
        })?;
    let warning = request.trace_id.as_deref().and_then(|trace| {
        let recorded = log.is_some_and(|file| {
            catalog
                .record_outline(file, OWNER, trace, &data, ms)
                .is_ok()
        });
        (!recorded).then_some("目录已保存，但本次导入历史未能写入，无需重复保存。")
    });
    Ok(serde_json::json!({"data":data,"warning":warning}))
}

#[tauri::command]
pub async fn local_save_textbook_outline(
    app: AppHandle,
    state: State<'_, Inspections>,
    inspection_id: String,
    request_id: String,
    request: Outline,
) -> Result<serde_json::Value, String> {
    let id = Uuid::parse_str(&inspection_id).map_err(|_| RECHECK)?;
    Uuid::parse_str(&request_id).map_err(|_| "保存请求编号无效。")?;
    let checked = state
        .checked
        .lock()
        .map_err(|_| BUSY)?
        .iter()
        .rev()
        .find(|(key, _)| *key == id)
        .map(|(_, item)| item.clone())
        .ok_or(RECHECK)?;
    let path = learning_db_path(&app)?;
    let log = crate::curriculum::telemetry_path(
        &path,
        std::env::var("LEXDISTILL_TELEMETRY_DB").ok().as_deref(),
    );
    tauri::async_runtime::spawn_blocking(move || {
        let saved = save_confirmed(&path, log.as_deref(), &checked, request)?;
        Ok(
            serde_json::json!({"userId":OWNER,"requestId":request_id,"inspectionId":inspection_id,
            "data":saved["data"],"warning":saved["warning"]}),
        )
    })
    .await
    .map_err(|_| "目录保存异常结束，请重新检测后核对。".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::fingerprint;
    use sha2::Digest;
    use std::sync::atomic::AtomicBool;

    #[test]
    fn confirmed_outline_round_trip() {
        use super::*;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let path = root.join("learn.db");
        catalog()
            .unwrap()
            .ensure_store(&path, OWNER, lexdistill_runtime::now().unwrap())
            .unwrap();
        let log = root.join("timeline.db");
        rusqlite::Connection::open(&log).unwrap().execute_batch(
            "CREATE TABLE otel_timeline_events(sequence INTEGER PRIMARY KEY, user_id TEXT, trace_id TEXT,
             document_id TEXT, category TEXT, name TEXT, occurred_at TEXT, detail_json TEXT)"
        ).unwrap();
        let file = root.join("book0.pdf");
        let original = b"%PDF-1.7\n% outline 0\n%%EOF\n";
        std::fs::write(&file, original).unwrap();
        let request = || {
            serde_json::from_value(serde_json::json!({
            "title":"Walking", "language":"en", "filePath":file, "traceId":"outline-0",
            "tocEntries":[
                {"id":"unit","title":"Unit","level":"unit","startPage":1},
                {"id":"ch","title":"Chapter","level":"chapter","parentId":"unit","startPage":1},
                {"id":"l1","title":"First","level":"lesson","parentId":"ch","startPage":2,"endPage":20},
                {"id":"s","title":"Inside","level":"section","parentId":"l1","startPage":3},
                {"id":"s2","title":"More","level":"section","parentId":"l1","startPage":4},
                {"id":"session","title":"Second","level":"session","parentId":"ch","startPage":5,"endPage":7},
                {"id":"review","title":"Summary","level":"section","parentId":"unit","startPage":8,"endPage":10}
            ]
        })).unwrap()
        };
        let checked = CheckedPdf {
            file_path: file.to_str().unwrap().to_owned(),
            hash: fingerprint(file.to_str().unwrap(), &AtomicBool::new(false)).unwrap(),
            updated_at: None,
        };
        let save = |log: Option<&Path>| save_confirmed(&path, log, &checked, request());
        let first = save(Some(&log)).unwrap();
        assert!(first["warning"].is_null());
        assert_eq!(first["data"]["totalEntries"], 3);
        let id = first["data"]["documentId"].as_str().unwrap();
        assert_eq!(save(Some(&log)).unwrap(), first);
        let db = rusqlite::Connection::open(&path).unwrap();
        let events = rusqlite::Connection::open(&log).unwrap();
        assert_eq!(
            events
                .query_row(
                    "SELECT count(*) FROM otel_timeline_events WHERE document_id=?1",
                    [id],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
            1
        );
        assert_eq!(
            catalog()
                .unwrap()
                .inspect_textbook(&path, OWNER, &checked.hash)
                .unwrap()["matchedDocument"]["documentId"],
            id
        );
        let failed_log = save(Some(&root.join("missing.db"))).unwrap();
        assert_eq!(failed_log["data"], first["data"]);
        assert!(failed_log["warning"].is_string());
        std::fs::write(&file, b"%PDF-1.7\n% replaced").unwrap();
        assert!(save(Some(&log)).is_err());
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM documents WHERE user_id=?1",
                [OWNER],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        std::fs::write(&file, original).unwrap();
        assert_eq!(save(Some(&log)).unwrap(), first);
    }

    #[test]
    fn pdf_file_checks() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("教材.PDF");
        let quoted = format!(" \"{}\" ", path.display());
        let running = AtomicBool::new(false);
        let check = |path: &str| fingerprint(path, &running);
        assert!(check("relative.pdf").is_err());
        assert!(check(&quoted).is_err());
        std::fs::write(&path, b"%PDF-1.7\n% book\n%%EOF\n").unwrap();
        assert_eq!(
            check(&quoted).unwrap(),
            "8a57f3af725485cc47114c3c691591d2654d48a7e1e123df64ae2558cae85d68"
        );
        let other = dir.path().join("text.txt");
        std::fs::copy(&path, &other).unwrap();
        assert!(check(other.to_str().unwrap()).is_err());
        let cancelled = AtomicBool::new(true);
        assert!(fingerprint(&quoted, &cancelled).is_err());
        std::fs::write(&path, b"not a pdf").unwrap();
        assert!(check(&quoted).is_err());
        let large = std::fs::File::create(&path).unwrap();
        assert!(check(&quoted).is_err());
        large.set_len(500 * 1024 * 1024 + 1).unwrap();
        drop(large);
        assert!(check(&quoted).is_err());
        let mut bytes = vec![1u8; 200_001];
        bytes[..5].copy_from_slice(b"%PDF-");
        std::fs::write(&path, &bytes).unwrap();
        assert_eq!(
            check(&quoted).unwrap(),
            format!("{:x}", sha2::Sha256::digest(&bytes))
        );
    }
}
