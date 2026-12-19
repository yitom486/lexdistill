//! Keep the Rust-only suite independent from the reference runtime.
//! CI also runs this test with the repository's frozen Bun dependencies.
use lexdistill_core::fsrs::{Card, Error, Rating, schedule};
use serde::Deserialize;
use std::process::Command;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    algorithm_id: String,
    version: String,
    parent: Option<usize>,
    input: Card,
    rating: String,
    now_ms: i64,
    expected: Expected,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Expected {
    Card(Card),
    Error(String),
}

#[test]
#[ignore = "requires Bun with the frozen workspace dependencies"]
fn compare_ts_fsrs() {
    let mut baseline = None;
    for tz in ["UTC", "Asia/Shanghai", "America/Los_Angeles"] {
        let run = Command::new("bun")
            .arg("tests/reference.ts")
            .env("TZ", tz)
            .output()
            .expect("start Bun FSRS reference");
        assert!(
            run.status.success(),
            "{}",
            String::from_utf8_lossy(&run.stderr)
        );
        if let Some(ref utc) = baseline {
            assert!(*utc == run.stdout, "time zone affected reference in {tz}");
        }
        let cases: Vec<Case> = serde_json::from_slice(&run.stdout).expect("reference cases");
        let mut results: Vec<Option<Card>> = Vec::new();
        let mut errors = 0;
        for (i, case) in cases.iter().enumerate() {
            let input = match case.parent {
                Some(parent) => results[parent].expect("parent must have completed"),
                None => case.input,
            };
            let detail = || {
                format!(
                    "{tz} row {i}, {} at {}, input {input:?}",
                    case.rating, case.now_ms
                )
            };
            assert_eq!(input, case.input, "history diverged at {}", detail());
            let result = serde_json::from_value::<Rating>(case.rating.clone().into())
                .map_err(|_| Error::InvalidInput)
                .and_then(|rating| {
                    schedule(
                        &case.algorithm_id,
                        &case.version,
                        input,
                        rating,
                        case.now_ms,
                    )
                });
            match (&case.expected, result) {
                (Expected::Card(expected), Ok(trace)) => {
                    assert_eq!(trace.output_state, *expected, "{}", detail());
                    results.push(Some(trace.output_state));
                }
                (Expected::Error(code), Err(error)) => {
                    assert_eq!(serde_json::to_value(error).unwrap(), *code, "{}", detail());
                    errors += 1;
                    results.push(None);
                }
                (_, result) => panic!("unexpected result {result:?} at {}", detail()),
            }
        }
        assert_eq!((cases.len(), errors), (1364 + 512 + 32 + 7, 7));
        println!(
            "{tz}: {} states matched exactly, {errors} errors matched",
            cases.len() - errors
        );
        baseline = Some(run.stdout);
    }
}
