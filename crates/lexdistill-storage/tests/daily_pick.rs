use lexdistill_storage::desktop::catalog::Catalog;
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{collections::HashSet, process::Command};

#[test]
#[ignore = "checks Rust daily word selection against Gateway on a temporary database"]
fn daily_pick_matches_gateway() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("local.db");
    let manifest = dir.path().join("catalog.json");
    let output = dir.path().join("expected.json");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&manifest)
            .status()
            .unwrap()
            .success()
    );
    assert!(
        Command::new("bun")
            .arg("tests/daily_pick_reference.ts")
            .arg(&path)
            .arg(&output)
            .status()
            .unwrap()
            .success()
    );
    let bytes = std::fs::read(manifest).unwrap();
    let catalog = Catalog::decode(&bytes).unwrap();
    let cases: Vec<Value> = serde_json::from_slice(&std::fs::read(output).unwrap()).unwrap();
    assert_eq!(cases.len(), 27);
    let db = Connection::open(&path).unwrap();
    let version = || {
        db.query_row("PRAGMA data_version", [], |r| r.get::<_, u32>(0))
            .unwrap()
    };
    let initial = version();
    for case in &cases {
        let request = serde_json::from_value(case["request"].clone()).unwrap();
        let actual = catalog
            .daily_pick(&path, case["userId"].as_str().unwrap(), request)
            .unwrap();
        assert_eq!(serde_json::to_value(actual).unwrap(), *case);
    }
    let request = |v: Value| serde_json::from_value(v).unwrap();
    let pick = |value| catalog.daily_pick(&path, "student_web_01", request(value));
    for patch in [
        json!({"bankId":"ko-starter"}),
        json!({"count":0}),
        json!({"count":51}),
        json!({"courseUnitId":"ja-u-greet"}),
        json!({"courseUnitId":"unknown"}),
    ] {
        let mut req = cases[0]["request"].clone();
        req.as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        assert!(pick(req).is_err());
    }
    let allowed: HashSet<_> = cases[0]["words"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["entryId"].as_str().unwrap())
        .collect();
    let random = json!({"lang":"en","count":12,"bankId":"en-starter","order":"random"});
    let mut orders = HashSet::new();
    for _ in 0..8 {
        let result = serde_json::to_value(pick(random.clone()).unwrap()).unwrap();
        let ids: Vec<_> = result["words"]
            .as_array()
            .unwrap()
            .iter()
            .map(|w| w["entryId"].as_str().unwrap())
            .collect();
        assert_eq!(ids.iter().collect::<HashSet<_>>().len(), 12);
        assert!(ids.iter().all(|id| allowed.contains(id)));
        orders.insert(ids.join(","));
    }
    assert!(orders.len() > 1);
    // Today's catalog only ships N5. Use an isolated N4 bank to test a real lock.
    let mut fixture: Value = serde_json::from_slice(&bytes).unwrap();
    let groups = fixture["wordlists"]["groups"].as_array_mut().unwrap();
    let group = groups.iter_mut().find(|g| g["id"] == "ja-n5-core").unwrap();
    group["jlpt"] = json!("N4");
    group["id"] = json!("ja-n4-core");
    let synthetic = Catalog::decode(&serde_json::to_vec(&fixture).unwrap()).unwrap();
    let n4 = json!({"lang":"ja","count":3,"bankId":"ja-n4-core","order":"sequential"});
    let locked = serde_json::to_value(
        synthetic
            .daily_pick(&path, "below", request(n4.clone()))
            .unwrap(),
    )
    .unwrap();
    assert_eq!(locked["words"], json!([]));
    assert_eq!(
        locked["locked"],
        json!({"requiredJlpt":"N4","currentMastery":0.0,"requiredMastery":0.8})
    );
    assert_eq!(locked["pick"]["skippedLocked"], 100);
    let unlocked = serde_json::to_value(
        synthetic
            .daily_pick(&path, "student_web_01", request(n4))
            .unwrap(),
    )
    .unwrap();
    assert_eq!(unlocked["pick"]["returned"], 3);
    assert_eq!(version(), initial);
}
