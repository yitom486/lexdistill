use super::*;
use std::os::unix::fs::{symlink, PermissionsExt};

// Deliberately no real CLI, provider keys, login directory or installed database.
// The fixture uses the very same stdio entry point as the bundled desktop app.
#[test]
#[ignore = "requires a compiled Gateway, desktop executable and Bun"]
fn compiled_native_agent() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let path = root.join("学习.db");
    crate::local_review::catalog()
        .unwrap()
        .ensure_store(&path, OWNER, crate::local_review::now().unwrap())
        .unwrap();
    let scripts = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../gateway/scripts")
        .canonicalize()
        .unwrap();
    let bun = std::env::split_paths(&std::env::var_os("PATH").unwrap())
        .map(|p| p.join("bun"))
        .find(|p| p.is_file())
        .unwrap()
        .canonicalize()
        .unwrap();
    symlink(&bun, root.join("bun")).unwrap();
    for (name, file) in [
        ("codex", "native-agent.mjs"),
        ("opencode", "native-acp.mjs"),
    ] {
        let cli = root.join(name);
        let fixture = serde_json::to_string(&scripts.join("fixtures").join(file)).unwrap();
        std::fs::write(&cli, format!("#!/usr/bin/env bun\nimport {fixture};\n")).unwrap();
        std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    let pdf_runtime = std::env::var_os("LEXDISTILL_TEST_PDF_RUNTIME")
        .map(PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/pdf-runtime"));
    let port = gateway_port::pick_gateway_port().unwrap().to_string();
    let mut command = Command::new(std::env::var_os("LEXDISTILL_TEST_GATEWAY").unwrap());
    command.env_clear();
    let key = configure(&mut command);
    let mut child = command
        .current_dir(root)
        .env("HOME", root)
        .env("PATH", root)
        .env("CODEX_HOME", root)
        .env("GATEWAY_PORT", &port)
        .env("LEXDISTILL_DB", &path)
        .env(
            "LEXDISTILL_PDF_RUNTIME_DIR",
            pdf_runtime.canonicalize().unwrap(),
        )
        .env("LEXDISTILL_RUNTIME_DIR", root.join("runtime"))
        .env(
            "LEXDISTILL_AGENT_HOST",
            std::env::var_os("LEXDISTILL_TEST_NATIVE_HOST").unwrap(),
        )
        .env("LEXDISTILL_ACP_LEDGER_PATH", root.join("ledger.json"))
        .env("ACP_DATA_DIR", root.join("acp"))
        .env("NODE_ENV", "test")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let stdout = child.stdout.take().unwrap();
    let sidecar = GatewaySidecar::new(child);
    listen(stdout, &sidecar.child, path.clone(), key);
    let mut check = Command::new(&bun)
        .arg(scripts.join("check-native-agent.ts"))
        .current_dir(root)
        .env_clear()
        .env("HOME", root)
        .env("PATH", root)
        .env("GATEWAY_PORT", port)
        .env("NODE_ENV", "test")
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(50);
    let status = loop {
        if let Some(status) = check.try_wait().unwrap() {
            break status;
        }
        if Instant::now() > deadline {
            let _ = check.kill();
            let _ = check.wait();
            panic!("desktop Agent acceptance timed out");
        }
        std::thread::sleep(Duration::from_millis(40));
    };
    sidecar.shutdown();
    let trace = std::fs::read_to_string(root.join("trace")).unwrap_or_default();
    assert!(status.success(), "synthetic peer operations:\n{trace}");
    assert!(trace.contains("called tutor_current_question"));
    assert!(trace.contains("called learning.plan"));
    for tool in ["write_grammar", "write_vocabulary", "write_exercises"] {
        assert_eq!(trace.matches(&format!("called {tool}")).count(), 3);
    }
    for marker in ["alpha", "beta", "gamma"] {
        assert_eq!(trace.matches(&format!("marker {marker}")).count(), 1);
    }
    assert_eq!(trace.matches("called mistakes.list").count(), 2);
    assert_eq!(trace.matches("marker plugin").count(), 2);
    assert_eq!(trace.matches("marker custom-chat").count(), 1);
    assert!(trace.contains("session/close"));
    assert!(trace.contains("session/delete"));
    assert!(trace.contains("thread/resume"));
    assert!(trace.contains("turn/interrupt"));
    assert_eq!(trace.matches("marker private").count(), 0);
    let history = std::fs::read_to_string(root.join("ledger.json")).unwrap();
    for private in [
        "fixture-only",
        "/mcp/session/st-",
        "迟到的内容",
        "question-only",
        "Private exam",
        "iVBOR",
    ] {
        assert!(!history.contains(private));
    }
    let db = rusqlite::Connection::open(path).unwrap();
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM document_imports WHERE document_id='native-agent-book' AND status='done' AND lessons=3",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        2
    );
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM assessment_model_requests WHERE request_id='exam' AND status='completed' AND model_id='test-lex' AND result_json NOT LIKE '%iVBOR%'",
            [],
            |r| r.get::<_, i64>(0)
        ).unwrap(), 1
    );
    assert_eq!(
        db.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| r
            .get::<_, i64>(
            0
        ))
        .unwrap(),
        0
    );
}
