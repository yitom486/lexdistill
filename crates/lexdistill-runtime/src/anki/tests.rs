use super::push::{Push, push};
use super::*;
use std::path::PathBuf;

fn fixture() -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("study.db");
    catalog()
        .unwrap()
        .ensure_store(&path, OWNER, now().unwrap())
        .unwrap();
    (tmp, path)
}

#[test]
fn settings_are_local_and_partial_updates_preserve_the_port() {
    let (_tmp, path) = fixture();
    let initial = read_settings(&path).unwrap();
    assert!(!initial.enabled);
    assert_eq!(initial.endpoint, "http://127.0.0.1:8765");
    let save = |enabled, endpoint: Option<&str>| {
        save_settings(
            &path,
            Patch {
                enabled,
                endpoint: endpoint.map(str::to_owned),
            },
        )
    };
    save(None, Some(" http://LOCALHOST:17777/ ")).unwrap();
    save(Some(true), None).unwrap();
    for bad in [
        "https://example.com",
        "http://localhost.invalid",
        "http://localhost@remote",
        "http://name:pw@localhost",
        "file:///tmp/x",
        "http://127.0.0.1:0",
    ] {
        assert!(save(Some(false), Some(bad)).is_err(), "{bad}");
    }
    let current = read_settings(&path).unwrap();
    assert!(current.enabled);
    assert_eq!(current.endpoint, "http://localhost:17777");
    assert_eq!(save(Some(false), None).unwrap().endpoint, current.endpoint);
    assert_eq!(save(None, Some("")).unwrap().endpoint, initial.endpoint);
}

use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::Instant,
};

struct Server {
    url: String,
    port: u16,
    calls: Arc<Mutex<Vec<Value>>>,
    stop: Arc<AtomicBool>,
    worker: Option<thread::JoinHandle<()>>,
}

impl Server {
    fn start(mut reply: impl FnMut(&Value) -> Value + Send + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();
        let calls = Arc::new(Mutex::new(vec![]));
        let stop = Arc::new(AtomicBool::new(false));
        let (log, done) = (calls.clone(), stop.clone());
        let worker = thread::spawn(move || {
            let until = Instant::now() + Duration::from_secs(30);
            while !done.load(Ordering::Acquire) && Instant::now() < until {
                let Ok((mut socket, _)) = listener.accept() else {
                    thread::sleep(Duration::from_millis(3));
                    continue;
                };
                socket
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut buf = BufReader::new(&socket);
                let mut size = 0;
                for line in buf.by_ref().lines() {
                    let line = line.unwrap();
                    if line.is_empty() {
                        break;
                    }
                    if let Some(len) = line.to_ascii_lowercase().strip_prefix("content-length: ") {
                        size = len.parse().unwrap();
                    }
                }
                let mut bytes = vec![0; size];
                buf.read_exact(&mut bytes).unwrap();
                let request: Value = serde_json::from_slice(&bytes).unwrap();
                log.lock().unwrap().push(request.clone());
                let body = reply(&request).to_string();
                write!(
                    socket,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            }
        });
        Self {
            url: format!("http://127.0.0.1:{port}"),
            port,
            calls,
            stop,
            worker: Some(worker),
        }
    }
}
impl Drop for Server {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        self.worker.take().unwrap().join().unwrap();
    }
}
fn run(f: impl std::future::Future<Output = ()>) {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(f);
}

#[test]
fn disabled_status_is_silent_and_invalid_probes_are_disconnected() {
    run(async {
        let server = Server::start(|_| json!({"error":null,"result":"6"}));
        for enabled in [false, true] {
            let result = status(Settings {
                enabled,
                endpoint: server.url.clone(),
            })
            .await
            .unwrap();
            assert!(!result.connected);
            assert_eq!(result.anki_version, None);
        }
        assert_eq!(
            *server.calls.lock().unwrap(),
            [json!({"version":6,"action":"version","params":{}})]
        );
    });
}

fn seed(path: &Path) {
    rusqlite::Connection::open(path).unwrap().execute_batch(r#"
      INSERT INTO flashcards (id,user_id,language,type,front,back,phonetic,source_entry_id,tags,fsrs)
      VALUES ('item','student_web_01','ja','VOCABULARY','word','meaning','phonetic','src','[]','{}'),
             ('private','other','ja','VOCABULARY','secret','private',NULL,NULL,'[]','{}');
      INSERT INTO local_dictionary_entries(id,language,headword,reading,meanings_json,pronunciation_json,source_label,license_note,created_at)
      VALUES ('src','ja','食べる','たべる','["to eat & drink"]','{"pitch":{"positions":[0],"label":"⓪"}}','example','test','2026-12-20');
    "#).unwrap();
}

fn request(card: &str) -> Push {
    serde_json::from_value(json!({"cardId":card})).unwrap()
}

fn success(r: &Value) -> Value {
    assert_eq!(r["version"], 6);
    let result = match r["action"].as_str().unwrap() {
        "version" => json!(6),
        "deckNames" | "modelNames" => json!([]),
        "createDeck" => json!(31),
        "createModel" => json!({"id":123}),
        "storeMediaFile" => r["params"]["filename"].clone(),
        "addNote" => json!(987),
        action => panic!("unexpected action {action}"),
    };
    json!({"error":null,"result":result})
}

#[test]
fn push_is_scoped_ordered_and_duplicate_safe() {
    let (_tmp, path) = fixture();
    seed(&path);
    let mut added = false;
    let server = Server::start(move |r| {
        if r["action"] == "addNote" && std::mem::replace(&mut added, true) {
            return json!({"error":"cannot create note because it is a duplicate","result":null});
        }
        success(r)
    });
    let configure = |enabled| {
        save_settings(
            &path,
            Patch {
                enabled: Some(enabled),
                endpoint: Some(server.url.clone()),
            },
        )
        .unwrap()
    };
    run(async {
        configure(false);
        assert!(push(path.clone(), request("item"), None).await.is_err());
        configure(true);
        assert!(push(path.clone(), request("private"), None).await.is_err());
        assert!(push(path.clone(), request("missing"), None).await.is_err());
        assert!(server.calls.lock().unwrap().is_empty());
        let result = push(path.clone(), request("item"), None).await.unwrap();
        assert_eq!(result.note_id, 987);
        assert!(!result.audio_stored && result.audio_skipped_reason.is_some());
        let error = push(path.clone(), request("item"), None)
            .await
            .err()
            .unwrap();
        assert!(error.contains("重复"));
    });
    let calls = server.calls.lock().unwrap();
    assert_eq!(calls.len(), 12);
    assert_eq!(
        calls[4]["params"]["inOrderFields"],
        json!(["Expression", "Reading", "Meaning", "Sentence", "Pitch"])
    );
    let note = &calls[5]["params"]["note"];
    assert_eq!(note["fields"]["Expression"], "食べる");
    assert_eq!(note["fields"]["Meaning"], "<div>to eat &amp; drink</div>");
    assert!(note["fields"]["Pitch"].as_str().unwrap().contains("<svg"));
    assert_eq!(note["tags"], json!(["lexdistill", "example"]));
    assert_eq!(
        note["options"],
        json!({"allowDuplicate":false,"duplicateScope":"deck"})
    );
}

#[test]
fn audio_uses_separate_service_and_existing_field() {
    let (_tmp, path) = fixture();
    seed(&path);
    let anki = Server::start(|r| {
        if r["action"] == "canAddNotes" {
            json!({"error":null,"result":[true]})
        } else {
            success(r)
        }
    });
    let tts = Server::start(
        |_| json!({"ok":true,"audioBase64":"YWJj","mimeType":"audio/mpeg","usedFallback":true}),
    );
    save_settings(
        &path,
        Patch {
            enabled: Some(true),
            endpoint: Some(anki.url.clone()),
        },
    )
    .unwrap();
    let payload = || {
        serde_json::from_value(
            json!({"cardId":"item","tts":{"provider":"gemini","apiKey":"test-secret"}}),
        )
        .unwrap()
    };
    run(async {
        assert!(push(path.clone(), payload(), None).await.is_err());
        assert!(anki.calls.lock().unwrap().is_empty());
        let result = push(path.clone(), payload(), Some(tts.port)).await.unwrap();
        assert!(result.audio_stored && result.tts_warning.is_some());
    });
    let audio = tts.calls.lock().unwrap();
    assert_eq!(audio[0]["text"], "たべる");
    assert_eq!(audio[0]["credentials"]["geminiApiKey"], "test-secret");
    let calls = anki.calls.lock().unwrap();
    assert!(!json!(*calls).to_string().contains("test-secret"));
    let fields = &calls.last().unwrap()["params"]["note"]["fields"];
    assert_eq!(
        fields["Meaning"],
        "<div>to eat &amp; drink</div>[sound:ss-item-ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad.mp3]"
    );
    assert!(fields.get("Audio").is_none());
}

#[test]
fn duplicate_preflight_prevents_synthesis_and_upload() {
    let (_tmp, path) = fixture();
    seed(&path);
    let anki = Server::start(|r| {
        if r["action"] == "canAddNotes" {
            json!({"error":null,"result":[false]})
        } else {
            success(r)
        }
    });
    let tts = Server::start(|_| json!({}));
    save_settings(
        &path,
        Patch {
            enabled: Some(true),
            endpoint: Some(anki.url.clone()),
        },
    )
    .unwrap();
    run(async {
        let payload =
            serde_json::from_value(json!({"cardId":"item","tts":{"provider":"local"}})).unwrap();
        assert!(
            push(path.clone(), payload, Some(tts.port))
                .await
                .err()
                .unwrap()
                .contains("重复")
        );
    });
    assert!(tts.calls.lock().unwrap().is_empty());
    assert_eq!(
        anki.calls.lock().unwrap().last().unwrap()["action"],
        "canAddNotes"
    );
}

#[test]
fn mismatched_fields_and_invalid_receipts_do_not_trigger_retries() {
    let (_tmp, path) = fixture();
    seed(&path);
    run(async {
        for mismatched in [true, false] {
            let server = Server::start(move |r| {
                let result = match r["action"].as_str().unwrap() {
                    "deckNames" => json!(["LexDistill"]),
                    "modelNames" => json!(["LexDistill Basic"]),
                    "modelFieldNames" if mismatched => {
                        json!(["Reading", "Expression", "Meaning", "Sentence", "Pitch"])
                    }
                    "modelFieldNames" => {
                        json!(["Expression", "Reading", "Meaning", "Sentence", "Pitch"])
                    }
                    "addNote" => Value::Null,
                    _ => return success(r),
                };
                json!({"result":result,"error":null})
            });
            save_settings(
                &path,
                Patch {
                    enabled: Some(true),
                    endpoint: Some(server.url.clone()),
                },
            )
            .unwrap();
            let err = push(path.clone(), request("item"), None)
                .await
                .err()
                .unwrap();
            assert!(err.contains(if mismatched {
                "字段"
            } else {
                "是否已写入"
            }));
            let calls = server.calls.lock().unwrap();
            assert_eq!(
                calls.iter().filter(|r| r["action"] == "addNote").count(),
                usize::from(!mismatched)
            );
        }
    });
}

#[test]
fn explicit_synthesis_failure_does_not_add_a_silent_note() {
    let (_tmp, path) = fixture();
    seed(&path);
    let anki = Server::start(|r| {
        if r["action"] == "canAddNotes" {
            json!({"error":null,"result":[true]})
        } else {
            success(r)
        }
    });
    let tts = Server::start(|_| json!({"ok":false,"error":"test-secret"}));
    save_settings(
        &path,
        Patch {
            enabled: Some(true),
            endpoint: Some(anki.url.clone()),
        },
    )
    .unwrap();
    run(async {
        let payload =
            serde_json::from_value(json!({"cardId":"item","tts":{"provider":"local"}})).unwrap();
        let err = push(path.clone(), payload, Some(tts.port))
            .await
            .err()
            .unwrap();
        assert!(err.contains("合成失败") && !err.contains("test-secret"));
    });
    assert_eq!(tts.calls.lock().unwrap().len(), 1);
    assert_eq!(
        anki.calls.lock().unwrap().last().unwrap()["action"],
        "canAddNotes"
    );
}

#[test]
fn settings_rollback_and_no_network_for_tampered_endpoints() {
    let (_tmp, path) = fixture();
    let server = Server::start(success);
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch("CREATE TRIGGER change_settings AFTER INSERT ON anki_settings BEGIN UPDATE anki_settings SET enabled=0; END;").unwrap();
    assert!(
        save_settings(
            &path,
            Patch {
                enabled: Some(true),
                endpoint: Some(server.url.clone())
            }
        )
        .is_err()
    );
    assert_eq!(read_settings(&path).unwrap().endpoint, DEFAULT_ENDPOINT);
    db.execute_batch("DROP TRIGGER change_settings; INSERT INTO anki_settings VALUES ('default',1,'http://example.invalid','bad')").unwrap();
    assert!(read_settings(&path).is_err());
    run(async {
        let error = push(path, request("item"), None).await.err().unwrap();
        assert_eq!(error, BAD_URL);
    });
    assert!(server.calls.lock().unwrap().is_empty());
}

#[test]
fn audio_with_distinct_content_does_not_overwrite_another_cards_media() {
    let mut count = 0;
    let server = Server::start(move |_| {
        count += 1;
        json!({"ok":true,"audioBase64":if count==1{"YWJj"}else{"ZGVm"},"mimeType":"audio/wav","usedFallback":false})
    });
    let client = Connect::new(&server.url).unwrap();
    run(async {
        let get = |id| {
            audio::synthesize(
                &client.client,
                server.port,
                serde_json::from_value(json!({"provider":"local"})).unwrap(),
                "x",
                "en",
                id,
            )
        };
        let first = get("dictionary-shared-prefix-12345-1").await.unwrap();
        let second = get("dictionary-shared-prefix-12345-2").await.unwrap();
        assert_ne!(first.name, second.name);
    });
}

#[test]
fn confirming_a_note_rechecks_language_target_and_payload_before_network() {
    use super::push::Confirmation;
    use lexdistill_storage::desktop::cards::Language::{En, Ja};
    let (_tmp, path) = fixture();
    seed(&path);
    let server = Server::start(success);
    let configure = |endpoint: String| {
        save_settings(
            &path,
            Patch {
                enabled: Some(true),
                endpoint: Some(endpoint),
            },
        )
        .unwrap()
    };
    configure(server.url.clone());
    let preview = |lang| Confirmation::preview(&path, lang, "item", "study-basic");
    assert!(preview(En).is_err());
    let initial = preview(Ja).unwrap();
    run(async {
        assert!(initial.send(path.clone(), En).await.is_err());
        configure(format!("{}/changed", server.url));
        assert!(initial.send(path.clone(), Ja).await.is_err());
        configure(server.url.clone());
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute(
            "UPDATE local_dictionary_entries SET headword='飲む' WHERE id='src'",
            [],
        )
        .unwrap();
        assert!(initial.send(path.clone(), Ja).await.is_err());
        assert!(server.calls.lock().unwrap().is_empty());
        assert_eq!(
            preview(Ja)
                .unwrap()
                .send(path.clone(), Ja)
                .await
                .unwrap()
                .note_id,
            987
        );
    });
    let log = server.calls.lock().unwrap();
    assert_eq!(
        log.last().unwrap()["params"]["note"]["fields"]["Expression"],
        "飲む"
    );
}
