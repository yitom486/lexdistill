use super::*;
use crate::{gateway_port, GatewaySidecar};
use std::process::Stdio;
use std::time::{Duration, Instant};

#[test]
fn rejects_unrelated_logs_and_expired_writes() {
    let path = Path::new("missing-database");
    let frame = json!({"id":uuid::Uuid::new_v4().to_string(),"expires":1,"input":{
        "userId":"u","cardId":"c","rating":"GOOD","expectedDueAt":"due","expectedReps":0}});
    let line = format!("@review key {frame}");
    assert!(handle(path, &line, "different").is_none());
    assert!(handle(path, &line, "key").unwrap().contains("database"));
    assert!(handle(path, "@review key {}", "key").is_none());
}

fn exercise(binary: Option<std::ffi::OsString>) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let path = root.join("学习.db");
    let port = gateway_port::pick_gateway_port().unwrap().to_string();
    let script =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../gateway/scripts/check-desktop-review.ts");
    let source = binary.is_none();
    let mut command = if let Some(bin) = binary {
        Command::new(bin)
    } else {
        let mut cmd = Command::new("bun");
        cmd.arg(&script).arg("--source");
        cmd
    };
    let key = configure(&mut command);
    let mut child = command
        .current_dir(root)
        .env("GATEWAY_PORT", &port)
        .env("LEXDISTILL_DB", &path)
        .env("LEXDISTILL_RUNTIME_DIR", root.join("runtime"))
        .env("HOME", root)
        .env("USERPROFILE", root)
        .env("ACP_DATA_DIR", root.join("acp"))
        .env("LEXDISTILL_ACP_LEDGER_PATH", root.join("ledger.json"))
        .env("NODE_ENV", "test")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let stdout = child.stdout.take().unwrap();
    let sidecar = GatewaySidecar::new(child);
    listen(stdout, &sidecar.child, path.clone(), key);
    let mut driver = if source {
        None
    } else {
        Some(
            Command::new("bun")
                .arg(&script)
                .current_dir(root)
                .env("GATEWAY_PORT", port)
                .spawn()
                .unwrap(),
        )
    };
    let deadline = Instant::now() + Duration::from_secs(40);
    let status = loop {
        let status = if let Some(client) = driver.as_mut() {
            client.try_wait().unwrap()
        } else {
            sidecar
                .child
                .lock()
                .unwrap()
                .as_mut()
                .unwrap()
                .try_wait()
                .unwrap()
        };
        if let Some(s) = status {
            break s;
        }
        if Instant::now() > deadline {
            if let Some(client) = driver.as_mut() {
                let _ = client.kill();
                let _ = client.wait();
            }
            panic!("desktop review timed out")
        }
        std::thread::sleep(Duration::from_millis(40));
    };
    sidecar.shutdown();
    assert!(status.success());
    assert_eq!(
        lexdistill_storage::replay::verify_reviews(&path, "rc3_user").unwrap(),
        2
    );
}

#[test]
#[ignore = "requires Bun with frozen dependencies"]
fn source_gateway_http_and_mcp() {
    exercise(None)
}

#[test]
#[ignore = "requires the compiled gateway path"]
fn compiled_gateway_http() {
    exercise(Some(std::env::var_os("LEXDISTILL_TEST_GATEWAY").unwrap()))
}
