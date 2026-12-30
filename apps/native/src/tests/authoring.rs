use super::*;
use crate::assessment::{
    self, Assistance, review,
    syllabus::{self, Slot, Spec},
};
use lexdistill_runtime::{OWNER, curriculum};
use lexdistill_storage::desktop::evidence::{AssessmentRead, AssessmentWrite};
use serde_json::{Value, json};
use std::{path::Path, sync::Arc};

fn bank(path: &Path) {
    profile::load(path, Some(En)).unwrap();
    let file = json!({"format":"csv","label":"Class","rights":"original","url":null,
        "text":"id,language,type,skillId,prompt,answer,explanation,A,B\nq1,en,choice,en.vocab,Choose the drink.,A,Water is a drink.,Water,Blue\nq2,en,fill,en.vocab,I drink ___.,water,Water 表示水。,,"});
    let preview = curriculum::assessment(
        path,
        En,
        AssessmentRead::ImportPreview { file: file.clone() },
    )
    .unwrap();
    let token = preview["data"]["token"].as_str().unwrap().to_owned();
    curriculum::assessment_write(path, En, AssessmentWrite::Import { file, token }).unwrap();
}

#[test]
fn coverage_checks_material_reuse_staleness_and_weighted_scores() {
    let tmp = tempfile::tempdir().unwrap();
    let db = tmp.path().join("syllabus.db");
    bank(&db);
    let mut spec = Spec {
        title: "课堂".into(),
        version: "1".into(),
        source: "自编".into(),
        language: En,
        materials: "unopened".into(),
        rows: syllabus::options(&db, En).unwrap(),
    };
    assert_eq!(spec.rows.len(), 2);
    spec.rows[0].points = 4;
    spec.rows[1].points = 7;
    let preview = |spec: &Spec| syllabus::coverage(&db, En, &Arc::new(spec.clone())).unwrap();
    let report = preview(&spec);
    assert!(report.description.contains("11 分"));
    let open = |i, lang| Write::Row(report.rows[0].actions[i as usize].1.clone()).commit(&db, lang);
    assert!(open(0, Ko).is_err());
    let Some(Route::Paper(id)) = open(0, En).unwrap().1 else {
        panic!()
    };
    assert_eq!(open(0, En).unwrap().1, Some(Route::Paper(id.clone())));
    assert!(open(1, En).is_err());
    let missing = preview(&spec);
    assert!(missing.description.contains("缺 2 题"));
    // A gap can navigate to a preview or the importer, never open a paper.
    assert!(
        missing
            .rows
            .iter()
            .flat_map(|r| &r.actions)
            .all(|(_, a)| matches!(
                a,
                workspace::Action::Open(Route::FillGaps(..) | Route::QuestionImport)
            ))
    );
    assert_eq!(assessment::history(&db, En).unwrap().rows.len(), 1);
    spec.materials = "any".into();
    assert!(!preview(&spec).rows[0].actions.is_empty());
    let paper = assessment::read(&db, En, &id).unwrap();
    paper
        .submission(
            vec!["B".into(), "water".into()],
            Assistance::DeclaredSolo,
            true,
        )
        .unwrap()
        .commit(&db, En)
        .unwrap();
    let graded = assessment::read(&db, En, &id).unwrap();
    let score = graded.score.as_ref().unwrap();
    assert_eq!((score.earned, score.possible), (7, 11));
    let dispute = graded.evidence(1, "one").unwrap();
    assert!(dispute.commit(&db, Ja).is_err());
    dispute.commit(&db, En).unwrap();
    dispute.commit(&db, En).unwrap();
    assert!(preview(&spec).description.contains("缺 1 题"));
    assert!(spec.validate(Ja).is_err());
    spec.rows.push(spec.rows[0].clone());
    assert!(spec.validate(En).is_err());
    spec.rows.pop();
    spec.rows[0].count = 50;
    assert!(spec.validate(En).is_err());
    spec.rows = vec![Slot {
        skill_id: "jp.vocab".into(),
        ..Slot::blank()
    }];
    assert!(spec.validate(En).is_err());
}

// An offline AI-origin fixture in a fresh test library. Reuse the importer for
// canonical content, then assign test provenance before any paper is opened.
pub(crate) fn pending_bank(path: &Path) {
    use sha2::{Digest, Sha256};
    bank(path);
    let mut db = rusqlite::Connection::open(path).unwrap();
    let tx = db.transaction().unwrap();
    for (i, external) in ["q1", "q2"].into_iter().enumerate() {
        let (version, mut source): (String, String) = tx
            .query_row(
                "SELECT version_id,provenance_json FROM assessment_origins WHERE external_id=?1",
                [external],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        let mut provenance: Value = serde_json::from_str(&source).unwrap();
        provenance["kind"] = json!("ai");
        provenance["model"] = json!("offline-test");
        provenance["evidence"] = if i == 0 {
            json!({"kind":"rule","quote":null})
        } else {
            json!({"kind":"quote","quote":"..."})
        };
        source = provenance.to_string();
        let name = format!("fixture-{i}");
        let identity = serde_json::to_vec(&(OWNER, En, "ai:fixture", &name, 1, &version)).unwrap();
        let key = format!("{:x}", Sha256::digest(identity));
        tx.execute("UPDATE assessment_origins SET id=?1,external_id=?2,source_key='ai:fixture',provenance_json=?3 WHERE external_id=?4",rusqlite::params![key,name,source,external]).unwrap();
    }
    tx.execute("UPDATE assessment_versions SET state='pending'", [])
        .unwrap();
    tx.commit().unwrap();
}

#[test]
fn human_review_is_scoped_and_a_conflict_never_exposes_approval() {
    let tmp = tempfile::tempdir().unwrap();
    let db = tmp.path().join("pending.db");
    pending_bank(&db);
    assert!(
        assessment::library(&db, En)
            .unwrap()
            .rows
            .iter()
            .all(|r| r.actions.is_empty())
    );
    let list = review::library(&db, En).unwrap();
    assert_eq!(list.rows.len(), 2);
    for row in list.rows {
        let Action::Open(Route::Inspect(id)) = &row.actions[0].1 else {
            panic!()
        };
        assert!(review::inspect(&db, Ko, id).is_err());
        let detail = review::inspect(&db, En, id).unwrap();
        let buttons = &detail.rows.last().unwrap().actions;
        let conflict = row.title.starts_with("I drink");
        assert_eq!(buttons.len(), if conflict { 1 } else { 2 });
        assert_eq!(
            buttons[0].0,
            if conflict {
                "弃用此题"
            } else {
                "审核通过"
            }
        );
        let decide = |lang| Write::Row(buttons[0].1.clone()).commit(&db, lang);
        assert!(decide(Ja).is_err());
        decide(En).unwrap();
        decide(En).unwrap();
        assert!(review::inspect(&db, En, id).is_err());
        if !conflict {
            assert!(Write::Row(buttons[1].1.clone()).commit(&db, En).is_err());
        }
    }
    assert_eq!(
        assessment::library(&db, En)
            .unwrap()
            .rows
            .iter()
            .filter(|r| !r.actions.is_empty())
            .count(),
        1
    );
    assert!(review::library(&db, En).unwrap().rows.is_empty());
    let count: i64 = rusqlite::Connection::open(db)
        .unwrap()
        .query_row("SELECT count(*) FROM assessment_reviews", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 2);
}

#[test]
fn today_does_not_relabel_an_existing_run_when_the_template_changes() {
    use crate::plan::{
        Block,
        templates::{self, Edit},
    };
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("today.db");
    let progress = profile::load(&db, Some(En)).unwrap();
    let day = &progress.daily_task.activity_date;
    let mut draft = templates::open(&db, En, None).unwrap();
    draft.body.name = "混合练习".into();
    draft.body.blocks = templates::KINDS
        .iter()
        .map(|(kind, _)| Block::new(kind))
        .collect();
    let save = Edit::save(draft);
    assert!(Write::Row(save.clone()).commit(&db, Ja).is_err());
    for _ in 0..2 {
        Write::Row(save.clone()).commit(&db, En).unwrap();
    }
    let saved = json!(curriculum::practice_templates(&db, En).unwrap())["data"].clone();
    assert_eq!(saved.as_array().unwrap().len(), 1);
    let id = saved[0]["id"].as_str().unwrap();
    let next = || templates::scheduled(&db, En, day).unwrap().remove(0);
    let Some(Route::Run(run)) = Write::Row(next().actions[0].1.clone())
        .commit(&db, En)
        .unwrap()
        .1
    else {
        panic!()
    };
    let mut edited = templates::open(&db, En, Some(id)).unwrap();
    let mut outdated = edited.clone();
    edited.body.blocks[0].count = 19;
    Write::Row(Edit::save(edited)).commit(&db, En).unwrap();
    outdated.body.name = "过期".into();
    assert!(Write::Row(Edit::save(outdated)).commit(&db, En).is_err());
    let row = next();
    assert!(matches!(&row.actions[0].1,Action::Open(Route::Run(found)) if found==&run));
    assert!(
        row.detail.contains("综合题 × 3") && !row.detail.contains("× 19"),
        "frozen run shown with new target: {}",
        row.detail
    );
    assert_eq!(
        json!(curriculum::practice_run(&db, En, run).unwrap())["data"]["run"]["blocks"][0]["count"],
        3
    );
}
