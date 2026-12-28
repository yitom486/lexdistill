use lexdistill_core::morphology::{Pos, Rules};
use serde::Deserialize;
use serde_json::Value;
use std::process::Command;

#[derive(Deserialize)]
struct Reference {
    rules: Rules,
    cases: Vec<(String, String, Value)>,
    labels: Vec<(String, Value)>,
}

#[test]
#[ignore = "compares the desktop rule catalog against the TypeScript analyzers"]
fn morphology_matches_lexicon_in_candidate_order() {
    let run = Command::new("bun")
        .arg("tests/morphology_reference.ts")
        .output()
        .unwrap();
    assert!(
        run.status.success(),
        "{}",
        String::from_utf8_lossy(&run.stderr)
    );
    let reference: Reference = serde_json::from_slice(&run.stdout).unwrap();
    let rules = reference.rules;
    assert!(reference.cases.len() > 300);
    println!(
        "{} surfaces, {} labels",
        reference.cases.len(),
        reference.labels.len()
    );
    for (lang, surface, expected) in reference.cases {
        let actual = match lang.as_str() {
            "en" => rules.english(&surface),
            "ja" => rules.japanese(&surface),
            "ko" => rules.korean(&surface),
            _ => unreachable!(),
        };
        assert_eq!(
            serde_json::to_value(actual).unwrap(),
            expected,
            "{lang} {surface}"
        );
    }
    for (label, expected) in reference.labels {
        assert_eq!(
            serde_json::to_value(Pos::of_label(&label)).unwrap(),
            expected,
            "{label}"
        );
    }
}
