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
    fn command(dir: &std::path::Path) -> (Command, tempfile::TempDir) {
        let home = tempfile::tempdir().unwrap();
        let file = env::var_os("LEXDISTILL_CODEX_TEST_SERVER")
            .expect("use the acp-client 0.1.4 test server");
        let exe = home
            .path()
            .join(format!("codex{}", env::consts::EXE_SUFFIX));
        fs::copy(&file, &exe).unwrap();
        let mut command = match env::var_os("LEXDISTILL_TEST_NATIVE_HOST") {
            Some(host) => {
                let mut desktop = Command::new(host);
                desktop.arg("--agent-stdio");
                desktop
            }
            None => Command::new(env!("CARGO_BIN_EXE_lexdistill-agent")),
        };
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
        (command, home)
    }
    fn spawn(dir: &std::path::Path) -> Self {
        let (mut command, home) = Self::command(dir);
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
fn trace_context_is_per_command_and_never_reaches_the_model() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("mode"), "steer-media").unwrap();
    let mut worker = Worker::spawn(dir.path());
    let trace_id = "1234567890abcdef1234567890abcdef";
    let parent = "fedcba9876543210";
    let header = format!("00-{trace_id}-{parent}-01");
    worker.send(json!({"op":"open","id":1,"traceparent":header}));
    let opened = worker.next();
    assert_eq!(opened["ok"], true);
    let meta = &opened["telemetry"];
    assert_eq!(meta["traceId"], trace_id);
    assert_eq!(meta["parentSpanId"], parent);
    assert_eq!(meta["spanId"].as_str().unwrap().len(), 16);
    assert_ne!(meta["spanId"], parent);
    assert!(meta["durationMs"].as_f64().unwrap() >= 0.0);
    assert!(!meta.to_string().contains("saved"));
    worker.send(json!({"op":"prompt","id":2,"blocks":[],"traceparent":header}));
    let rejected = worker.next();
    assert_eq!(rejected["code"], "E_ACP_INPUT");
    assert_eq!(rejected["telemetry"]["traceId"], trace_id);
    assert_ne!(rejected["telemetry"]["spanId"], meta["spanId"]);
    for (id, bad) in [
        (3, "invalid"),
        (4, "00-00000000000000000000000000000000-fedcba9876543210-01"),
    ] {
        worker.send(json!({"op":"prompt","id":id,"blocks":[],"traceparent":bad}));
        assert_eq!(
            worker.next(),
            json!({"id":id,"ok":false,"code":"E_ACP_INPUT"})
        );
    }
    worker.send(json!({"op":"close","id":5}));
    assert_eq!(worker.next(), json!({"id":5,"ok":true,"value":null}));
    assert!(
        !fs::read_to_string(dir.path().join("log"))
            .unwrap()
            .contains(trace_id)
    );
}

#[test]
#[ignore = "official codex-test-server"]
fn learning_mode_is_ephemeral_and_never_prefetches_data() {
    use lexdistill_agent::tutor::{Mode, Phase, Tutor};
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("mode"), "ephemeral").unwrap();
    let (cmd, _home) = Worker::command(dir.path());
    let tutor = Tutor::start_with(
        cmd,
        None,
        None,
        Mode::Learning(std::sync::Arc::new(|_| panic!("unexpected read"))),
    )
    .unwrap();
    tutor.send(None, "stream").unwrap();
    let until = std::time::Instant::now() + Duration::from_secs(12);
    while tutor.snapshot().phase == Phase::Running {
        assert!(std::time::Instant::now() < until);
        std::thread::sleep(Duration::from_millis(10));
    }
    let state = tutor.snapshot();
    assert_eq!(state.phase, Phase::Ready, "{state:?}");
    assert_eq!(state.turns[0].answer, "abcdef");
    assert!(state.approval.is_none());
    drop(tutor);
    assert!(!dir.path().join("saved").exists());
    let mut worker = Worker::spawn(dir.path());
    let url = format!(
        "http://127.0.0.1:3000/mcp/session/st-{}",
        uuid::Uuid::new_v4()
    );
    worker.send(json!({"op":"open","id":1,"textOnly":true,"ephemeral":false,"mcp":url}));
    assert_eq!(worker.next()["ok"], false);
}

#[test]
#[ignore = "official codex-test-server"]
fn tutor_saved_session_only_resumes_on_a_new_prompt() {
    use lexdistill_agent::tutor::{History, Mode, Phase, Tutor};
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("mode"), "steer-media").unwrap();
    let history =
        || History::open(dir.path().join("history.json"), "owner", "en", None, None).unwrap();
    let log = || fs::read_to_string(dir.path().join("log")).unwrap();
    let wait = |tutor: &Tutor| {
        let until = std::time::Instant::now() + Duration::from_secs(12);
        while tutor.snapshot().phase == Phase::Running {
            assert!(std::time::Instant::now() < until);
            std::thread::sleep(Duration::from_millis(10));
        }
        let state = tutor.snapshot();
        assert_eq!(state.phase, Phase::Ready, "{state:?}");
        assert_eq!(state.turns.last().unwrap().answer, "abcdef");
    };
    let (cmd, _home) = Worker::command(dir.path());
    let tutor = Tutor::start_with(cmd, None, None, Mode::Saved(history())).unwrap();
    let id = tutor.send(None, "stream").unwrap();
    wait(&tutor);
    drop(tutor);
    let before = log();
    let (cmd, _home2) = Worker::command(dir.path());
    let tutor = Tutor::start_with(cmd, None, None, Mode::Saved(history())).unwrap();
    assert_eq!(tutor.snapshot().turns[0].id, id);
    assert_eq!(log(), before);
    tutor.send(Some(id), "stream").unwrap();
    wait(&tutor);
    drop(tutor);
    assert_eq!(log().matches("thread/start").count(), 1);
    assert_eq!(log().matches("thread/resume").count(), 1);
    assert_eq!(log().matches("turn/start").count(), 2);
}

#[test]
#[ignore = "official codex-test-server"]
fn tutor_resubscribe_does_not_replay_or_cancel_another_turn() {
    use lexdistill_agent::tutor::{Phase, Tutor};
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("mode"), "ephemeral").unwrap();
    let (command, _home) = Worker::command(dir.path());
    let tutor = Tutor::start(command, None, None).unwrap();
    let wait = |phase, text: &str| {
        let until = std::time::Instant::now() + Duration::from_secs(12);
        loop {
            let state = tutor.snapshot();
            if state.phase == phase && state.turns.last().is_some_and(|t| t.answer == text) {
                return state;
            }
            assert!(
                state.phase != Phase::Failed && std::time::Instant::now() < until,
                "{state:?}"
            );
            std::thread::sleep(Duration::from_millis(15));
        }
    };
    let first = tutor.send(None, "stream").unwrap();
    wait(Phase::Ready, "abcdef");
    assert!(tutor.send(None, "stream").is_err());
    let second = tutor.send(Some(first), "hold").unwrap();
    let active = wait(Phase::Running, "ready");
    assert_eq!(active.turns.len(), 2);
    assert!(tutor.send(Some(second), "duplicate").is_err());
    assert!(tutor.stop(first).is_err());
    assert_eq!(tutor.snapshot().turns[1].id, second);
    tutor.stop(second).unwrap();
    assert!(wait(Phase::Ready, "ready").turns[1].cancelled);
    drop(tutor);
    assert!(!dir.path().join("saved").exists());
    let log = fs::read_to_string(dir.path().join("log")).unwrap();
    assert_eq!(log.matches("thread/start").count(), 1);
    assert_eq!(log.matches("turn/start").count(), 2);
}

#[tokio::test]
#[ignore = "official codex-test-server"]
async fn isolated_stop_interrupts_one_active_turn_and_leaves_no_saved_thread() {
    use lexdistill_agent::tutor::{IsolatedError, isolated_text};
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("mode"), "ephemeral").unwrap();
    let (command, _home) = Worker::command(dir.path());
    let (stop, cancel) = tokio::sync::watch::channel(false);
    let log = || fs::read_to_string(dir.path().join("log")).unwrap_or_default();
    let (outcome, ()) = tokio::time::timeout(Duration::from_secs(20), async {
        tokio::join!(
            isolated_text(command, None, None, "hold".into(), cancel),
            async {
                while !log().contains("turn/start") {
                    tokio::time::sleep(Duration::from_millis(15)).await;
                }
                stop.send_replace(true);
            }
        )
    })
    .await
    .unwrap();
    assert!(matches!(outcome, Err(IsolatedError::Cancelled)));
    assert_eq!(log().matches("turn/start").count(), 1);
    assert_eq!(log().matches("turn/interrupt").count(), 1);
    assert!(!dir.path().join("saved").exists());
}

#[tokio::test]
#[ignore = "official codex-test-server"]
async fn isolated_text_has_one_turn_and_returns_the_confirmed_model() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("mode"), "ephemeral").unwrap();
    let (command, _home) = Worker::command(dir.path());
    let (_stop, cancel) = tokio::sync::watch::channel(false);
    let result =
        lexdistill_agent::tutor::isolated_text(command, None, None, "stream".into(), cancel)
            .await
            .unwrap();
    assert_eq!(result.text, "abcdef");
    assert!(!result.model.is_empty());
    assert!(!dir.path().join("saved").exists());
    let log = fs::read_to_string(dir.path().join("log")).unwrap();
    assert_eq!(log.matches("thread/start").count(), 1);
    assert_eq!(log.matches("turn/start").count(), 1);
}

#[tokio::test]
#[ignore = "official codex-test-server"]
async fn live_updates_catch_up_and_finish_after_stop() {
    use lexdistill_agent::tutor::{Phase, Tutor};
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("mode"), "ephemeral").unwrap();
    let (command, _home) = Worker::command(dir.path());
    let tutor = Tutor::start(command, None, None).unwrap();
    tokio::time::timeout(Duration::from_secs(15), async {
        let first = tutor.send(None, "stream").unwrap();
        let mut view = tutor.snapshot();
        let mut updates = tutor.follow(first, view.turns[0].answer.len()).unwrap();
        while view.phase == Phase::Running {
            updates.next().await.unwrap().apply(&mut view).unwrap();
            assert!("abcdef".starts_with(&view.turns[0].answer));
        }
        assert_eq!(view.phase, Phase::Ready);
        assert_eq!(view.turns[0].answer, "abcdef");
        assert_eq!(view.confirmed_model.as_deref(), Some("fixture-model"));
        // Tauri validates a strict JSON shape. Native selection metadata stays in Rust.
        assert_eq!(
            serde_json::to_value(&view)
                .unwrap()
                .as_object()
                .unwrap()
                .len(),
            3
        );
        let second = tutor.send(Some(first), "hold").unwrap();
        assert!(tutor.follow(first, 0).is_err());
        let mut view = tutor.snapshot();
        let mut updates = tutor.follow(second, view.turns[1].answer.len()).unwrap();
        while view.turns[1].answer.is_empty() {
            updates.next().await.unwrap().apply(&mut view).unwrap();
            assert_eq!(view.phase, Phase::Running);
        }
        drop(updates);
        let mut updates = tutor.follow(second, view.turns[1].answer.len()).unwrap();
        assert!(tutor.stop(first).is_err());
        tutor.stop(second).unwrap();
        while view.phase != Phase::Ready {
            updates.next().await.unwrap().apply(&mut view).unwrap();
            assert_ne!(view.phase, Phase::Failed);
        }
        assert!(view.turns[1].cancelled);
        assert_eq!(view.turns[1].answer, "ready");
        assert_eq!(view.turns.len(), 2);
    })
    .await
    .unwrap();
    drop(tutor);
    assert_eq!(
        fs::read_to_string(dir.path().join("log"))
            .unwrap()
            .matches("turn/start")
            .count(),
        2
    );
}

#[test]
#[ignore = "official codex-test-server"]
fn text_only_rejects_attachments_before_starting_a_turn() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("mode"), "ephemeral").unwrap();
    let mut worker = Worker::spawn(dir.path());
    worker.send(json!({"op":"open","id":1,"ephemeral":true,"textOnly":true}));
    assert_eq!(worker.answer(1)["audio"], false);
    worker.send(json!({"op":"prompt","id":2,"blocks":[{"type":"image","mimeType":"image/png","data":"eA=="}]}));
    assert_eq!(worker.next()["code"], "E_ACP_INPUT");
    worker.close();
    assert!(
        !fs::read_to_string(dir.path().join("log"))
            .unwrap()
            .contains("turn/start")
    );
}

#[test]
#[ignore = "official codex-test-server"]
fn tutor_crash_never_replays_or_reports_success() {
    use lexdistill_agent::tutor::{Phase, Tutor};
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("mode"), "ephemeral").unwrap();
    let (command, _home) = Worker::command(dir.path());
    let tutor = Tutor::start(command, None, None).unwrap();
    assert!(tutor.send(None, " ").is_err());
    let turn = tutor.send(None, "crash").unwrap();
    let until = std::time::Instant::now() + Duration::from_secs(12);
    while tutor.snapshot().phase == Phase::Running {
        assert!(std::time::Instant::now() < until);
        std::thread::sleep(Duration::from_millis(15));
    }
    let failed = tutor.snapshot();
    assert_eq!(failed.phase, Phase::Failed);
    assert!(failed.error.is_some());
    assert!(tutor.send(Some(turn), "again").is_err());
    assert!(tutor.stop(turn).is_err());
    drop(tutor);
    assert_eq!(
        fs::read_to_string(dir.path().join("log"))
            .unwrap()
            .matches("turn/start")
            .count(),
        1
    );
}

#[test]
#[ignore = "official codex-test-server"]
fn stream_restore_cancel() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("mode"), "steer-media").unwrap();
    let mut worker = Worker::spawn(dir.path());
    worker.open(None);
    worker.prompt(2, "stream");
    for (index, ch) in ["a", "b", "c", "d", "e", "f"].into_iter().enumerate() {
        assert_eq!(
            worker.next(),
            json!({"event":"update","turn":2,"seq":index+1,
            "update":{"type":"message_delta","role":"agent","text":ch}})
        );
    }
    assert_eq!(
        worker.answer(2),
        json!({"stopReason":"end_turn","eventCount":6})
    );
    worker.prompt(3, "hold");
    let ready = worker.next();
    assert_eq!(ready["seq"], 1);
    assert_eq!(ready["turn"], 3);
    worker.send(json!({"op":"cancel","id":4,"turn":3}));
    worker.answer(4);
    assert_eq!(
        worker.answer(3),
        json!({"stopReason":"cancelled","eventCount":1})
    );
    worker.close();
    let mut worker = Worker::spawn(dir.path());
    worker.open(Some("saved"));
    worker.prompt(2, "hold");
    assert_eq!(worker.next()["update"]["text"], "ready");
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
    assert!(options["models"][0].get("efforts").is_none());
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
    assert_eq!(worker.next()["update"]["text"], "ready");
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
