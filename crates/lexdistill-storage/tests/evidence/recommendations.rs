use super::*;
use lexdistill_storage::desktop::evidence::AssessmentRead::*;

fn plan_today(c: &Catalog, path: &std::path::Path, now: i64) -> Value {
    let input = json!({"operation":"studyPlan","userId":USER,"language":"en"});
    let report = c
        .study_request(path, USER, serde_json::from_value(input).unwrap(), now)
        .unwrap();
    report["today"].clone()
}

#[test]
#[ignore = "compare profile, advice windows and practice previews against the gateway"]
fn recommendations() {
    for mode in [
        "recommend",
        "recommend-none",
        "recommend-short",
        "recommend-transfer",
        "recommend-coach",
        "recommend-wait",
        "recommend-tie",
        "recommend-excluded",
    ] {
        let (_dir, path, c, e) = fixture(mode);
        let now = e["now"].as_i64().unwrap();
        let read = |request| {
            c.assessment_read(&path, USER, Language::En, request, now)
                .unwrap()
        };
        match mode {
            "recommend-tie" => assert_eq!(e["next"]["plan"]["level"], "a"),
            "recommend-transfer" => assert_eq!(e["next"]["plan"]["available"], 6),
            "recommend-excluded" => assert_eq!(e["profile"]["excluded"], 1),
            _ => (),
        }
        assert_eq!(read(Profile), e["profile"], "{mode}");
        assert_eq!(read(Next), e["next"], "{mode}");
        assert_eq!(read(Today), e["today"], "{mode}");
        assert_eq!(plan_today(&c, &path, now), e["today"], "{mode}");
        assert!(
            c.assessment_read(&path, USER, Language::Ja, Profile, now)
                .is_err()
        );
        for (user, lang) in [(USER, Language::Ja), ("other", Language::En)] {
            assert!(c.assessment_read(&path, user, lang, Today, now).is_err());
            assert!(c.assessment_read(&path, user, lang, Next, now).unwrap()["plan"].is_null());
        }
    }
}

#[test]
#[ignore = "redeem a desktop preview and replay daily resume and adjusted score"]
fn daily_slot() {
    let (dir, path, c, e) = fixture("recommend");
    let now = e["now"].as_i64().unwrap();
    let today = |ms| {
        c.assessment_read(&path, USER, Language::En, Today, ms)
            .unwrap()
    };
    let preview = today(now);
    let plan = &preview["result"]["plan"];
    let origins: Vec<_> = plan["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| &item["originId"])
        .collect();
    let receipt = dir.path().join("redeem.json");
    let input = json!({"mode":"practice","requestId":"rust","origins":origins,
        "practiceDay":preview["day"],"practiceToken":plan["token"]});
    fs::write(&receipt, input.to_string()).unwrap();
    for (mode, state) in [
        ("recommend-open", "resume"),
        ("recommend-submit", "submitted"),
    ] {
        assert!(
            Command::new("bun")
                .arg("tests/evidence_reference.ts")
                .arg(&path)
                .arg(&receipt)
                .arg(mode)
                .status()
                .unwrap()
                .success()
        );
        let expected: Value = serde_json::from_slice(&fs::read(&receipt).unwrap()).unwrap();
        assert_eq!(today(now), expected);
        assert_eq!(plan_today(&c, &path, now), expected);
        assert_eq!(expected["result"]["state"], state);
    }
    assert_eq!(today(now)["result"]["total"], 2);
    assert_ne!(today(now + 86_400_000)["result"]["state"], "submitted");
}
