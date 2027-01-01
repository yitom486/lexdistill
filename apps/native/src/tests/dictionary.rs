use super::*;
use crate::dictionary::{Command, Input, status};
use lexdistill_runtime::{OWNER, catalog_bytes};
use lexdistill_storage::desktop::{
    catalog::Catalog,
    dictionary_packages::install::{Content, Entry},
};
use rusqlite::Connection;

#[test]
fn dictionary_sources_are_explicit_and_reject_wrong_language_and_oversize() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    profile::load(&db, Some(En)).unwrap();
    for (lang, filename, license) in [
        (En, "english-wordnet-2025.xml.gz", "CC BY 4.0"),
        (Ja, "JMdict_e.gz", "CC BY-SA 4.0"),
        (Ko, "kengdic.tsv", "MPL 2.0 / LGPL 2.0+"),
    ] {
        let p = status(&db, lang).unwrap();
        assert!(p.source_url.starts_with("https://"));
        assert_eq!(p.filename(), filename);
        assert_eq!(p.license_name, license);
        assert!(p.entry_count.is_none() && p.toggle().is_none());
    }
    let file = dir.path().join("JMdict_e.gz");
    std::fs::File::create(&file)
        .unwrap()
        .set_len(32 * 1024 * 1024 + 1)
        .unwrap();
    let install = || Command::Install(Ja, None, Input::File(file.clone()));
    assert!(install().run(&db, Ko).unwrap_err().contains("语种"));
    assert!(install().run(&db, Ja).unwrap_err().contains("32 MiB"));
    assert!(status(&db, Ja).unwrap().installed_at.is_none());
}

#[test]
fn dictionary_updates_are_atomic_and_honor_disabled_sources_and_saved_cards() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    let before = study::queue(&db, Ja).unwrap().total;
    let mut config: serde_json::Value = serde_json::from_slice(&catalog_bytes().unwrap()).unwrap();
    for m in config["dictionaries"].as_array_mut().unwrap() {
        m["minEntryCount"] = 1.into();
    }
    let catalog = Catalog::decode(&serde_json::to_vec(&config).unwrap()).unwrap();
    let manifest = catalog.dictionary_manifest("jmdict-e").unwrap();
    let save = |expected: Option<&str>, ms, meaning: &str, repeat: usize| {
        let entries = (0..repeat)
            .map(|_| Entry {
                id: "jmdict-1".into(),
                word: "飛行船".into(),
                reading: "ひこうせん".into(),
                meanings: vec![meaning.into()],
                ..Entry::default()
            })
            .collect();
        catalog.install_dictionary_if_current(
            &db,
            manifest,
            Content {
                entries,
                ..Content::default()
            },
            ms,
            expected,
        )
    };
    let ms = 1_820_000_000_000;
    save(None, ms, "airship", 1).unwrap();
    let installed = status(&db, Ja).unwrap();
    assert_eq!(installed.entry_count, Some(1));
    assert!(status(&db, En).unwrap().entry_count.is_none());
    assert_eq!(study::queue(&db, Ja).unwrap().total, before);
    let mut entry = words::lookup(&db, Ja, "ひこうせん").unwrap().rows.remove(0);
    assert_eq!(entry.title, "飛行船");
    Write::Row(entry.actions.remove(0).1)
        .commit(&db, Ja)
        .unwrap();
    let previous = installed.installed_at.as_deref();
    assert!(save(None, ms + 1, "stale", 1).is_err());
    assert!(save(previous, ms + 1, "duplicate", 2).is_err());
    assert_eq!(
        words::lookup(&db, Ja, "飛行船").unwrap().rows[0].detail,
        "airship"
    );
    words::search_and_record(&db, Ja, "ひこうせん", "test-kana").unwrap();
    assert!(words::recent_practice(&db, Ja).unwrap().contains("飛行船"));
    installed.toggle().unwrap().run(&db, Ja).unwrap();
    assert!(words::recent_practice(&db, Ja).is_err());
    save(previous, ms + 2, "airship / blimp", 1).unwrap();
    assert!(save(previous, ms + 3, "stale", 1).is_err());
    assert!(words::lookup(&db, Ja, "飛行船").unwrap().rows.is_empty());
    let updated = status(&db, Ja).unwrap();
    assert_eq!(updated.enabled, Some(false));
    updated.toggle().unwrap().run(&db, Ja).unwrap();
    let saved = words::lookup(&db, Ja, "飛行船").unwrap();
    assert_eq!(saved.rows[0].detail, "airship / blimp");
    assert!(saved.rows[0].actions.is_empty());
    assert!(
        words::recent_practice(&db, Ja)
            .unwrap()
            .contains("airship / blimp")
    );
    assert_eq!(study::queue(&db, Ja).unwrap().total, before + 1);
}

#[test]
#[ignore = "requires official archives in LEXDISTILL_TEST_DICTIONARIES"]
fn dictionary_real_archives_install_and_query_offline() {
    let files = std::path::PathBuf::from(std::env::var_os("LEXDISTILL_TEST_DICTIONARIES").unwrap());
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    for (lang, term, query) in [
        (Ko, "도서관", "도서관"),
        (Ja, "図書館", "としょかん"),
        (En, "orbit", "Orbit"),
    ] {
        let before = study::queue(&db, lang).unwrap().total;
        let p = status(&db, lang).unwrap();
        let start = std::time::Instant::now();
        let command = Command::Install(lang, None, Input::File(files.join(p.filename())));
        let message = command.run(&db, lang).unwrap();
        eprintln!("{lang:?}: {message} in {:?}", start.elapsed());
        assert_eq!(study::queue(&db, lang).unwrap().total, before);
        let results = words::search_and_record(&db, lang, query, &workspace::new_id()).unwrap();
        let first = &results.rows[0];
        assert_eq!(first.title, term);
        assert!(first.note.contains(&p.provider));
        assert!(!first.detail.is_empty());
        if lang == En {
            let labels = results
                .rows
                .iter()
                .take(2)
                .map(|r| match &r.data {
                    workspace::RowData::Word { info, .. } => info.as_str(),
                    _ => panic!(),
                })
                .collect::<Vec<_>>();
            assert!(labels.contains(&"名词") && labels.contains(&"动词"));
        }
        let mut exact = words::lookup(&db, lang, query).unwrap().rows.remove(0);
        assert_eq!(exact.title, term);
        Write::Row(exact.actions.remove(0).1)
            .commit(&db, lang)
            .unwrap();
        assert_eq!(study::queue(&db, lang).unwrap().total, before + 1);
        let installed = status(&db, lang).unwrap();
        let count: u32 = Connection::open(&db)
            .unwrap()
            .query_row(
                "SELECT count(*) FROM local_dictionary_entries WHERE source_id=?1",
                [&installed.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(installed.entry_count, Some(count));
    }
    let conn = Connection::open(&db).unwrap();
    assert_eq!(
        conn.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
    assert!(
        !conn
            .prepare("PRAGMA foreign_key_check")
            .unwrap()
            .exists([])
            .unwrap()
    );
    let cards: u32 = conn
        .query_row(
            "SELECT count(*) FROM flashcards WHERE user_id=?1 AND (source_entry_id LIKE 'jmdict-e:%' OR source_entry_id LIKE 'oewn-2025:%' OR source_entry_id LIKE 'kengdic-2021:%')",
            [OWNER],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(cards, 3);
    // Time the user-visible read including the collection and package snapshots.
    for (lang, term) in [(En, "orbit"), (Ja, "としょかん"), (Ko, "도서관")] {
        let mut times = Vec::new();
        for _ in 0..7 {
            let t = std::time::Instant::now();
            assert!(!words::lookup(&db, lang, term).unwrap().rows.is_empty());
            times.push(t.elapsed().as_micros());
        }
        times.sort_unstable();
        eprintln!("lookup {lang:?} {term} median {} us", times[3]);
    }
    eprintln!("database {} bytes", db.metadata().unwrap().len());
}

#[test]
fn dictionary_reverse_matches_glosses_across_scripts_without_inventing_encounters() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lookup.db");
    profile::load(&db, Some(En)).unwrap();
    let conn = Connection::open(&db).unwrap();
    for (id, lang, word, meaning) in [
        ("part", "en", "terminal building", "機場的建築物"),
        ("name", "en", "Airport", "機場，美國地名。"),
        ("synonyms", "en", "airport", "飞机场，機場：飛機起降的地方"),
        ("prefix", "en", "skycap", "機場搬運工"),
        ("exact", "en", "airfield", "機場"),
        ("foreign", "ko", "공항", "机场"),
        ("japan", "ja", "銀行", "银行"),
        ("japan2", "ja", "バンク", "銀行"),
        ("verb", "ja", "食べる", "吃"),
    ] {
        conn.execute("INSERT INTO local_dictionary_entries(id,language,headword,meanings_json,source_label,license_note,created_at)
        VALUES(?1,?2,?3,json_array(?4),'fixture','test','2026-12-01T00:00:00.000Z')",rusqlite::params![id,lang,word,meaning]).unwrap();
    }
    let results = words::search_and_record(&db, En, "机场", "reverse-test").unwrap();
    assert_eq!(
        results
            .rows
            .iter()
            .map(|r| r.title.as_str())
            .take(2)
            .collect::<Vec<_>>(),
        ["airfield", "airport"]
    );
    assert!(results.description.contains("中文反查"));
    assert!(words::recent_practice(&db, En).is_err());
    assert_eq!(
        words::lookup(&db, En, "機場").unwrap().rows[0].title,
        "airfield"
    );
    assert_eq!(
        words::lookup(&db, Ja, "銀行").unwrap().rows[0].title,
        "銀行"
    );
    assert_eq!(
        words::lookup(&db, Ja, "中：銀行").unwrap().rows[0].title,
        "バンク"
    );
    let conjugated = words::lookup(&db, Ja, "食べました").unwrap();
    assert_eq!(
        conjugated.rows.first().map(|r| r.title.as_str()),
        Some("食べる")
    );
    assert!(words::lookup(&db, En, "中：机%").unwrap().rows.is_empty());
    assert_eq!(
        conn.query_row(
            "SELECT COUNT(*) FROM dictionary_search_history WHERE query='机场'",
            [],
            |r| r.get::<_, u32>(0)
        )
        .unwrap(),
        1
    );
    assert_eq!(
        conn.query_row(
            "SELECT COUNT(*) FROM encountered_terms WHERE headword='airfield'",
            [],
            |r| r.get::<_, u32>(0)
        )
        .unwrap(),
        0
    );
}

#[test]
fn dictionary_exact_term_precedes_partial_hits_in_search_and_history() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lookup.db");
    profile::load(&db, Some(En)).unwrap();
    let conn = Connection::open(&db).unwrap();
    for i in 0..=60 {
        let word = if i == 60 {
            "orbit".to_string()
        } else {
            format!("orbital {i}")
        };
        conn.execute("INSERT INTO local_dictionary_entries(id,language,headword,meanings_json,source_label,license_note,created_at)
        VALUES(?1,'en',?2,'[\"meaning\"]','sample','test','2026-12-01T00:00:00.000Z')",rusqlite::params![format!("fixture-{i}"),word]).unwrap();
    }
    let lookup = words::search_and_record(&db, En, "Orbit", "lookup-orbit").unwrap();
    assert_eq!(lookup.rows[0].title, "orbit");
    assert_eq!(
        words::lookup(&db, En, "orbit").unwrap().rows[0].title,
        "orbit"
    );
    let top: String = conn
        .query_row(
            "SELECT top_entry_id FROM dictionary_search_history WHERE query='Orbit'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(top, "fixture-60");
    // Distinguish a proper name from the common noun when both exist.
    conn.execute("INSERT INTO local_dictionary_entries(id,language,headword,meanings_json,source_label,license_note,created_at)
    VALUES('capital','en','Orbit','[\"proper noun\"]','sample','test','2026-12-01T00:00:00.000Z')",[]).unwrap();
    assert_eq!(
        words::lookup(&db, En, "Orbit").unwrap().rows[0].title,
        "Orbit"
    );
    assert_eq!(
        words::lookup(&db, En, "orbit").unwrap().rows[0].title,
        "orbit"
    );
}

#[test]
fn dictionary_chinese_cancel_or_oversize_does_not_produce_a_command() {
    use crate::dictionary::{Preparation, Progress};
    use tokio::sync::{oneshot, watch};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("zh.gz");
    let job = || Preparation::Chinese(Default::default(), Some(path.clone()));
    let (stop, cancel) = oneshot::channel();
    let (progress, observed) = watch::channel(Progress::Connecting);
    drop(stop);
    assert!(job().run(En, cancel, progress.clone()).unwrap().is_none());
    assert!(matches!(*observed.borrow(), Progress::Connecting));
    let (_stop, cancel) = oneshot::channel();
    std::fs::File::create(&path)
        .unwrap()
        .set_len(crate::dictionary::chinese::MAX_FILE + 1)
        .unwrap();
    assert!(matches!(job().run(En,cancel,progress),Err(e) if e.contains("320 MiB")));
}

#[test]
#[ignore = "requires Kaikki Chinese raw gzip in LEXDISTILL_TEST_DICTIONARIES/zh.gz"]
fn dictionary_real_chinese() {
    use crate::dictionary::{Preparation, Progress};
    let files = std::path::PathBuf::from(std::env::var_os("LEXDISTILL_TEST_DICTIONARIES").unwrap());
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("db");
    profile::load(&db, Some(En)).unwrap();
    let t = std::time::Instant::now();
    let initial = status(&db, En).unwrap().chinese.revisions();
    let (_stop, cancel) = tokio::sync::oneshot::channel();
    let (tx, progress) = tokio::sync::watch::channel(Progress::Connecting);
    let command = Preparation::Chinese(initial, Some(files.join("zh.gz")))
        .run(En, cancel, tx)
        .unwrap()
        .unwrap();
    assert!(matches!(*progress.borrow(), Progress::Reading));
    eprintln!("parsed in {:?}", t.elapsed());
    let message = command.run(&db, En).unwrap();
    eprintln!(
        "{message} committed in {:?} size {}",
        t.elapsed(),
        db.metadata().unwrap().len()
    );
    for (lang, query, word) in [
        (En, "中：机场", "airport"),
        (Ja, "ぎんこう", "銀行"),
        (Ko, "구거", "국어"),
    ] {
        let started = std::time::Instant::now();
        let items = words::lookup(&db, lang, query).unwrap();
        eprintln!(
            "lookup {query} {:?} in {:?}",
            items
                .rows
                .iter()
                .take(6)
                .map(|r| &r.title)
                .collect::<Vec<_>>(),
            started.elapsed()
        );
        let matched = items.rows.iter().find(|r| r.title == word).unwrap();
        if lang == En {
            assert_eq!(items.rows[0].title, "airport");
        }
        if lang == Ko {
            assert!(
                matches!(&matched.data,crate::workspace::RowData::Word{reading:Some(r),info,..} if r=="구거" && info.contains("IPA"))
            );
        }
    }
    for (lang, query) in [(En, "airport"), (Ja, "図書館"), (Ko, "도서관")] {
        let items = words::lookup(&db, lang, query).unwrap();
        assert_eq!(items.rows[0].title, query);
        assert!(items.rows[0].note.contains("中文维基词典"));
        let toggle = || {
            Command::ToggleChinese(
                lang,
                status(&db, lang).unwrap().chinese.toggle(lang).unwrap(),
            )
        };
        toggle().run(&db, lang).unwrap();
        assert!(
            !words::lookup(&db, lang, query)
                .unwrap()
                .rows
                .iter()
                .any(|r| r.note.contains("中文维基词典"))
        );
        for other in [En, Ja, Ko] {
            assert_eq!(
                status(&db, other).unwrap().chinese.status(other).unwrap().1,
                other != lang
            );
        }
        toggle().run(&db, lang).unwrap();
        assert!(
            words::lookup(&db, lang, query).unwrap().rows[0]
                .note
                .contains("中文维基词典")
        );
    }
    let conn = Connection::open(&db).unwrap();
    assert_eq!(
        conn.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
    assert!(
        !conn
            .prepare("PRAGMA foreign_key_check")
            .unwrap()
            .exists([])
            .unwrap()
    );
}
