use crate::assessment::materials::{Draft, Metadata, library, load};
use crate::question_file::Rights;
use crate::workspace::{Action, Route};
use lexdistill_storage::desktop::cards::Language::{En, Ja};
use serde_json::json;

fn source() -> Draft {
    Draft {
        lang: En,
        source: Metadata {
            label: "Field notes".into(),
            category: "Class".into(),
            url: Some("https://example.org/class".into()),
            rights: Rights::Original,
        },
        text: "Sam runs a small cafe near the station.".into(),
        fill: false,
        split: false,
    }
}

#[test]
fn archive_revisions_preserve_the_original_and_reject_wrong_profile_and_unsafe_urls() {
    let dir = tempfile::tempdir().unwrap();
    let path = &dir.path().join("test.db");
    crate::profile::load(path, Some(En)).unwrap();
    let original = source();
    assert!(original.save(path, Ja).is_err());
    assert!(original.preview(path, Ja).is_err());
    let mut draft = original.clone();
    for url in [
        "http://example.org/class",
        "https://example.org/book?private=1",
        "https://name@example.org/book",
    ] {
        draft.source.url = Some(url.to_owned());
        assert!(draft.save(path, En).is_err());
        assert!(draft.preview(path, En).is_err());
    }
    assert!(library(path, En).unwrap().rows.is_empty());
    original.save(path, En).unwrap();
    original.save(path, En).unwrap();
    let list = library(path, En).unwrap();
    assert_eq!(list.rows.len(), 1);
    let Action::Open(Route::Material(Some(h))) = &list.rows[0].actions[0].1 else {
        panic!()
    };
    let mut revised = load(path, En, h).unwrap();
    revised.text.push_str("\nA new revision.\n");
    revised.save(path, En).unwrap();
    assert_eq!(library(path, En).unwrap().rows.len(), 2);
    assert_eq!(load(path, En, h).unwrap(), original);
    assert!(library(path, Ja).unwrap().rows.is_empty());
    assert!(load(path, Ja, h).is_err());
}

#[test]
fn excerpt_boundaries_preserve_paragraphs_and_previews_never_save_the_source() {
    let dir = tempfile::tempdir().unwrap();
    let path = &dir.path().join("test.db");
    crate::profile::load(path, Some(En)).unwrap();
    let mut draft = source();
    draft.split = true;
    draft.text = "First line\r\nSecond line\r\n \r\nThird line\r\n\r\n".into();
    let p = draft.preview(path, En).unwrap();
    assert_eq!(
        p.payload()["excerpts"],
        json!(["First line\nSecond line", "Third line"])
    );
    for s in [
        "too short".into(),
        "abcdefghij\n\nABCDEfghij".into(),
        "😀".repeat(4001),
        (0..6)
            .map(|i| format!("Paragraph number {i}"))
            .collect::<Vec<_>>()
            .join("\n\n"),
    ] {
        draft.text = s;
        assert!(draft.preview(path, En).is_err());
    }
    draft.text = (0..5)
        .map(|i| format!("Paragraph number {i}"))
        .collect::<Vec<_>>()
        .join("\n\n");
    assert_eq!(
        draft.preview(path, En).unwrap().payload()["excerpts"]
            .as_array()
            .unwrap()
            .len(),
        5
    );
    assert!(library(path, En).unwrap().rows.is_empty());
}
