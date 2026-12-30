//! Explicit opt-in smoke test. Uses a signed-in Codex CLI and synthetic data only.
//! Never enable this in normal CI or the native fixture suite.
use lexdistill_agent::tutor::{History, LearningTool, Mode, Phase, Tutor};
use std::{
    process::Command,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

fn live(mode: Mode) -> (Tutor, tempfile::TempDir) {
    assert_eq!(std::env::var("LEXDISTILL_LIVE_TUTOR").as_deref(), Ok("1"));
    let dir = tempfile::tempdir().unwrap();
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_lexdistill-agent"));
    cmd.current_dir(dir.path());
    (Tutor::start_with(cmd, None, None, mode).unwrap(), dir)
}

fn prompt(tutor: &Tutor, text: &str, consent: Option<bool>) -> String {
    let previous = tutor.snapshot().turns.last().map(|v| v.id);
    let id = tutor.send(previous, text).unwrap();
    let deadline = Instant::now() + Duration::from_secs(105);
    let mut answered = false;
    loop {
        let snapshot = tutor.snapshot();
        if let Some(a) = snapshot.approval {
            assert!(
                !answered && matches!(a.tool, LearningTool::DueCards),
                "unexpected tool request"
            );
            tutor
                .answer(id, a.id, consent.expect("unexpected approval"))
                .unwrap();
            answered = true;
        }
        match snapshot.phase {
            Phase::Ready => {
                assert_eq!(answered, consent.is_some(), "missing approval");
                let turn = snapshot.turns.last().unwrap();
                assert_eq!(turn.id, id);
                assert!(!turn.cancelled);
                return turn.answer.trim().to_owned();
            }
            Phase::Running if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(100))
            }
            _ => panic!("live tutor did not complete: {:?}", snapshot.error),
        }
    }
}

#[test]
#[ignore = "requires explicit LEXDISTILL_LIVE_TUTOR=1, signed-in Codex and model quota"]
fn real_learning_consent() {
    for allow in [false, true] {
        let count = Arc::new(AtomicUsize::new(0));
        let calls = count.clone();
        let (tutor, _dir) = live(Mode::Learning(Arc::new(move |tool| {
            assert!(matches!(tool, LearningTool::DueCards));
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(serde_json::json!({"language":"en","data":{"dueCards":137}}))
        })));
        let answer = prompt(
            &tutor,
            "Call only the lexdistill-session due_cards MCP tool once, with no arguments. Output no commentary before or after. Final answer must consist solely of the integer returned by the tool, or the word DENIED if the tool reports an error or access is denied. Do not retry. Do not use any other tools.",
            Some(allow),
        );
        assert_eq!(count.load(Ordering::SeqCst), usize::from(allow));
        let expected = if allow { "137" } else { "DENIED" };
        assert!(
            answer.lines().last() == Some(expected),
            "unexpected final line (length {}, expected suffix {}, allow={allow})",
            answer.len(),
            answer.ends_with(expected)
        );
        if !allow {
            assert!(!answer.contains("137"));
        }
        eprintln!("Verified live consent allow={allow}");
    }
}

#[test]
#[ignore = "requires explicit LEXDISTILL_LIVE_TUTOR=1, creates a synthetic Codex thread"]
fn real_saved_resume() {
    let dir = tempfile::tempdir().unwrap();
    let open = || {
        Mode::Saved(
            History::open(dir.path().join("saved.json"), "synthetic", "en", None, None).unwrap(),
        )
    };
    let token = uuid::Uuid::new_v4().simple().to_string();
    {
        let (tutor, _dir) = live(open());
        let answer = prompt(
            &tutor,
            &format!(
                "Remember this test token only in this conversation: {token}. Reply only OK. Do not use tools."
            ),
            None,
        );
        assert!(answer == "OK", "unexpected first reply");
    }
    let (tutor, _dir) = live(open());
    assert_eq!(tutor.snapshot().turns.len(), 1);
    let answer = prompt(
        &tutor,
        "Reply only with the test token from my previous message. Do not use tools.",
        None,
    );
    assert!(answer == token, "original thread did not recall token");
}
