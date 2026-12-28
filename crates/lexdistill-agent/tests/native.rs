use serde_json::{Value, json};
use std::{
    env, fs,
    io::{BufRead, BufReader, Write},
    process::{Child, Command, Stdio},
    sync::mpsc,
    time::Duration,
};

struct Worker {
    proc: Child,
    lines: mpsc::Receiver<String>,
    home: tempfile::TempDir,
}
impl Worker {
    fn spawn(dir: &std::path::Path) -> Self {
        let home = tempfile::tempdir().unwrap();
        let file = env::var_os("LEXDISTILL_CODEX_TEST_SERVER")
            .expect("use the acp-client 0.1.4 test server");
        let exe = home
            .path()
            .join(format!("codex{}", env::consts::EXE_SUFFIX));
        fs::copy(&file, &exe).unwrap();
        let mut command = Command::new(env!("CARGO_BIN_EXE_lexdistill-agent"));
        command
            .current_dir(dir)
            .env_clear()
            .env("PATH", home.path())
            .env("HOME", home.path())
            .env("CODEX_HOME", home.path())
            .env("USERPROFILE", home.path());
        for k in ["SystemRoot", "WINDIR", "TEMP", "TMP"] {
            if let Some(v) = env::var_os(k) {
                command.env(k, v);
            }
        }
        let mut proc = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let (out, lines) = mpsc::channel();
        let reader = BufReader::new(proc.stdout.take().unwrap());
        std::thread::spawn(move || {
            for line in reader.lines().map_while(Result::ok) {
                if out.send(line).is_err() {
                    break;
                }
            }
        });
        Self { proc, lines, home }
    }
    fn send(&mut self, data: Value) {
        writeln!(self.proc.stdin.as_mut().unwrap(), "{data}").unwrap();
    }
    fn next(&self) -> Value {
        let line = self
            .lines
            .recv_timeout(Duration::from_secs(12))
            .expect("missing native frame");
        serde_json::from_str(&line).unwrap()
    }
    fn answer(&self, id: u64) -> Value {
        let frame = self.next();
        assert_eq!(frame["id"], id, "{frame}");
        assert_eq!(frame["ok"], true, "{frame}");
        frame["value"].clone()
    }
    fn open(&mut self, resume: Option<&str>) {
        self.send(json!({"op":"open","id":1,"resume":resume}));
        let reply = self.answer(1);
        assert_eq!(reply["sessionId"], "saved");
        assert_eq!(reply["restored"], resume.is_some());
    }
    fn prompt(&mut self, id: u64, text: &str) {
        self.send(json!({"op":"prompt","id":id,"blocks":[{"type":"text","text":text}]}));
    }
    fn close(&mut self) {
        self.send(json!({"op":"close","id":50}));
        self.answer(50);
        self.proc.stdin.take();
        assert!(self.proc.wait().unwrap().success());
        assert!(self.home.path().is_dir());
    }
}
impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.proc.kill();
        let _ = self.proc.wait();
    }
}

#[test]
#[ignore = "official codex-test-server"]
fn stream_restore_cancel() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("mode"), "steer-media").unwrap();
    let mut worker = Worker::spawn(dir.path());
    worker.open(None);
    worker.prompt(2, "stream");
    for ch in ["a", "b", "c", "d", "e", "f"] {
        assert_eq!(worker.next(), json!({"event":"text","turn":2,"text":ch}));
    }
    assert_eq!(worker.answer(2)["stopReason"], "end_turn");
    worker.close();
    let mut worker = Worker::spawn(dir.path());
    worker.open(Some("saved"));
    worker.prompt(2, "hold");
    assert_eq!(worker.next()["text"], "ready");
    worker.send(json!({"op":"cancel","id":3,"turn":1}));
    assert_eq!(worker.next()["ok"], false);
    worker.send(json!({"op":"cancel","id":4,"turn":2}));
    worker.answer(4);
    assert_eq!(worker.answer(2)["stopReason"], "cancelled");
    worker.close();
}

#[test]
#[ignore = "official codex-test-server"]
fn restore_does_not_fall_back_or_leak() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("mode"), "").unwrap();
    let mut worker = Worker::spawn(dir.path());
    worker.send(json!({"op":"open","id":1,"resume":"missing"}));
    let error = worker.next();
    assert_eq!(error["ok"], false);
    assert!(!error.to_string().contains("sensitive"));
    assert!(!dir.path().join("saved").exists());
    let log = fs::read_to_string(dir.path().join("log")).unwrap();
    assert!(log.contains("thread/resume") && !log.contains("thread/start"));
}

#[test]
#[ignore = "official codex-test-server"]
fn model_mismatch_and_invalid_mcp_never_start_a_turn() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("mode"), "steer-media").unwrap();
    for url in [
        "https://example.test/mcp/session/st-9eccd18c-eaf3-4fa9-add6-859407104d8d",
        "http://localhost:3000/other",
        "http://127.0.0.1:3000/mcp/session/st-not-a-uuid",
        "http://user:pass@127.0.0.1:3000/mcp/session/st-9eccd18c-eaf3-4fa9-add6-859407104d8d",
    ] {
        let mut worker = Worker::spawn(dir.path());
        worker.send(json!({"op":"open","id":1,"mcp":url}));
        assert_eq!(worker.next()["code"], "E_ACP_CONFIG");
    }
    assert!(!dir.path().join("log").exists());
    let mut worker = Worker::spawn(dir.path());
    worker.send(json!({"op":"open","id":1,"model":"wrong-model"}));
    assert_eq!(worker.next()["code"], "E_ACP_CONFIG");
    assert!(
        !fs::read_to_string(dir.path().join("log"))
            .unwrap()
            .contains("turn/start")
    );
}

#[test]
#[ignore = "official codex-test-server"]
fn catalog_without_persistent_conversation() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("mode"), "controls").unwrap();
    let mut worker = Worker::spawn(dir.path());
    worker.send(json!({"op":"catalog","id":1,"model":"big"}));
    let options = worker.answer(1);
    assert_eq!(options["models"][0]["value"], "fixture-model");
    assert_eq!(options["efforts"], json!(["high"]));
    assert_eq!(options["audioPromptSupport"], "supported");
    assert!(!dir.path().join("saved").exists());
    assert!(
        !fs::read_to_string(dir.path().join("log"))
            .unwrap()
            .contains("thread/")
    );
}

#[test]
#[ignore = "official codex-test-server"]
fn rejected_prompt_is_not_success_and_no_cross_turn_answers() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("mode"), "steer-media").unwrap();
    let mut worker = Worker::spawn(dir.path());
    worker.open(None);
    worker.prompt(2, "failed");
    assert_eq!(worker.next()["ok"], false);
    worker.send(json!({"op":"answer","id":3,"ticket":"foreign","allow":true,"turn":2}));
    assert_eq!(worker.next()["ok"], false);
    worker.close();
}

#[test]
#[ignore = "official codex-test-server"]
fn multiplexing_cannot_steal_the_active_turn() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("mode"), "steer-media").unwrap();
    let mut worker = Worker::spawn(dir.path());
    worker.open(None);
    worker.prompt(2, "hold");
    assert_eq!(worker.next()["text"], "ready");
    for (id, cmd) in [(3, "fork"), (4, "compact")] {
        worker.send(json!({"op":cmd,"id":id}));
        assert_eq!(worker.next()["ok"], false);
    }
    worker.prompt(5, "second");
    assert_eq!(worker.next()["ok"], false);
    worker.send(json!({"op":"cancel","id":6,"turn":2}));
    worker.answer(6);
    assert_eq!(worker.answer(2)["stopReason"], "cancelled");
    worker.close();
    assert_eq!(
        fs::read_to_string(dir.path().join("log"))
            .unwrap()
            .matches("turn/start")
            .count(),
        1
    );
}
