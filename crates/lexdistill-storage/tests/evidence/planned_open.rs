use super::*;
use lexdistill_storage::desktop::evidence::{AssessmentRead::Today, AssessmentWrite::Open};

const EN: Language = Language::En;

#[test]
#[ignore = "redeem Gateway coverage, reject gaps, replay a frozen paper in both runtimes"]
fn syllabus() {
    let (dir, path, c, e) = fixture("materials");
    let plans = &e["materials"]["plans"];
    let request = |i: usize| {
        json!({"mode":"exam","requestId":"by-plan",
        "coverageToken":plans[i]["result"]["token"],"syllabus":plans[i]["input"]})
    };
    let open = |input| c.assessment_write(&path, USER, EN, Open { input }, 1_796_000_000_000);
    assert!(open(request(1)).is_err());
    let mut changed = request(0);
    changed["syllabus"]["rows"][0]["points"] = json!(4);
    assert!(open(changed).is_err());
    let mut input = request(0);
    input["syllabus"]["source"] = json!(" Travel ");
    let first = open(input.clone()).unwrap();
    assert_eq!(first["request"], request(0));
    assert_eq!(first["paper"]["syllabus"], plans[0]["input"]);
    for i in 0..2 {
        assert_eq!(
            first["paper"]["items"][i]["externalId"],
            plans[0]["result"]["rows"][i]["matches"][0]["externalId"]
        );
    }
    assert_eq!(open(request(0)).unwrap(), first);
    input["requestId"] = json!("different");
    assert!(open(input).is_err());
    let receipt = dir.path().join("input.json");
    fs::write(&receipt, request(0).to_string()).unwrap();
    assert!(
        Command::new("bun")
            .arg("tests/evidence_reference.ts")
            .arg(&path)
            .arg(&receipt)
            .arg("redeem")
            .status()
            .unwrap()
            .success()
    );
}

fn practice(plan: &Value) -> Value {
    let origins: Vec<_> = plan["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| &item["originId"])
        .collect();
    json!({"practiceToken":plan["token"],"mode":"practice","requestId":"practice","origins":origins})
}

#[test]
#[ignore = "bind recommendation to profile, ordered origins, and current inventory"]
fn recommended() {
    let (_dir, path, c, e) = fixture("recommend");
    let now = e["now"].as_i64().unwrap();
    let input = practice(&e["next"]["plan"]);
    let open = |input| c.assessment_write(&path, USER, EN, Open { input }, now);
    for (user, lang) in [("other", EN), (USER, Language::Ja)] {
        assert!(
            c.assessment_write(
                &path,
                user,
                lang,
                Open {
                    input: input.clone()
                },
                now
            )
            .is_err()
        );
    }
    let mut swapped = input.clone();
    swapped["origins"].as_array_mut().unwrap().swap(0, 1);
    assert!(open(swapped).is_err());
    let mut other = input.clone();
    other["practiceToken"] = e["today"]["result"]["plan"]["token"].clone();
    assert!(open(other).is_err());
    let first = open(input.clone()).unwrap();
    assert_eq!(first["request"], input);
    assert_eq!(open(input.clone()).unwrap(), first);
    let mut stale = input;
    stale["requestId"] = json!("new");
    assert!(open(stale).is_err());
}

#[test]
#[ignore = "only one daily paper wins across windows and remains available after midnight"]
fn daily() {
    let (dir, path, c, e) = fixture("recommend");
    let now = e["now"].as_i64().unwrap();
    let tomorrow = now + 86_400_000;
    let mut input = practice(&e["today"]["result"]["plan"]);
    input["practiceDay"] = e["today"]["day"].clone();
    let open = |input, ms| c.assessment_write(&path, USER, EN, Open { input }, ms);
    assert!(open(input.clone(), tomorrow).is_err());
    let mut wrong = input.clone();
    wrong["practiceDay"] = json!("2001-01-01");
    assert!(open(wrong, now).is_err());
    let mut other = input.clone();
    other["requestId"] = json!("second");
    let first = std::thread::scope(|s| {
        let window = s.spawn(|| open(input.clone(), now));
        let second = open(other, now);
        let one = window.join().unwrap();
        assert_ne!(one.is_ok(), second.is_ok());
        one.or(second).unwrap()
    });
    assert_eq!(open(first["request"].clone(), tomorrow).unwrap(), first);
    let resume = c.assessment_read(&path, USER, EN, Today, tomorrow).unwrap();
    assert_eq!(
        resume["result"],
        json!({"state":"resume","paperId":first["paper"]["id"]})
    );
    let receipt = dir.path().join("input.json");
    fs::write(&receipt, first["request"].to_string()).unwrap();
    assert!(
        Command::new("bun")
            .arg("tests/evidence_reference.ts")
            .arg(&path)
            .arg(&receipt)
            .arg("recommend-open")
            .status()
            .unwrap()
            .success()
    );
}
