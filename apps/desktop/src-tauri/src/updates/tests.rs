use super::*;
fn offline_update(key: &str, version: &str, manifest: serde_json::Value) -> Update {
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.package_info_mut().version = version.parse().unwrap();
    context.config_mut().plugins.0.insert("updater".into(), serde_json::json!({
            "pubkey": key, "requireSignedVersion": true, "endpoints": ["https://example.invalid/latest.json"]
        }));
    let app = tauri::test::mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .unwrap();
    app.updater_builder()
        .target("linux-x86_64-deb")
        .executable_path("runtime-path/app")
        .configure_client(|_| panic!("unexpected network request"))
        .build()
        .unwrap()
        .restore_update(manifest)
        .unwrap()
        .unwrap()
}

#[test]
fn signed_cache_is_reused_but_replay_and_tampering_are_rejected() {
    // Public fixture only, signed with a disposable Tauri CLI key for 2.0.0.
    let key = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEJGQUQ2MEJDRUJBNDc5QzEKUldUQmVhVHJ2R0N0dnhCUEZjUGI2aHpkWXRtSHAvb21RRXlGR2c4d0lKMVF4ZmdJMjlSdFBxb1cK";
    let manifest = serde_json::json!({
        "version": "2.0.0",
        "platforms": { "linux-x86_64-deb": {
            "url": "https://github.com/yitom486/lexdistill/releases/download/v2.0.0/example.deb",
            "signature": "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVUQmVhVHJ2R0N0dnp0d0xwN1lOTUhnRGlIdzhSUUJHc1FzeDczeWJJKzZHZllnWGQ3M1ZNeG5Ddmt1cUFDcUZmUU53ZFpTemZ5eWxkT1ZyUXBjbXV6UkZpbkRiVzViMEE4PQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk3NDAzMDA1CWZpbGU6ZXhhbXBsZQl2ZXJzaW9uOjIuMC4wCkhMV3ErSGZqUG5Lc2xZa2tZKzdtY3F6NERtOE10QlBKaHpCS3pMWnhNMkxBRk5DeGVBK0l4bGZEYzE2a000blczTHhjTm5tWXZvS3ZDT3BiRTJGQ0J3PT0K"
        }}
    });
    let tmp = tempfile::tempdir().unwrap();
    let path = package(tmp.path(), "2.0.0");
    let update = offline_update(key, "1.0.0", manifest.clone());
    assert_eq!(
        Offer::new(update.clone(), tmp.path().into())
            .unwrap()
            .plan()
            .kind,
        "full"
    );
    let payload = b"LexDistill update fixture";
    std::fs::write(&path, payload).unwrap();
    let mut offer = Offer::new(update.clone(), tmp.path().into()).unwrap();
    assert_eq!(offer.plan().kind, "cached");
    tauri::async_runtime::block_on(offer.prepare(false)).unwrap();
    std::fs::write(&path, b"tampered").unwrap();
    assert!(Offer::new(update, tmp.path().into()).is_err());
    assert!(!path.exists());
    let mut replay = manifest;
    replay["version"] = "3.0.0".into();
    assert!(offline_update(key, "1.0.0", replay)
        .verify(payload)
        .is_err());
}

#[test]
fn only_our_versioned_release_assets_are_allowed() {
    let url = "https://github.com/yitom486/lexdistill/releases/download/v1.2.3/app.deb";
    assert!(release_url(url, "1.2.3"));
    assert!(!release_url(url, "1.2.4"));
    assert!(!release_url(
        &url.replace("github.com", "github.com.example"),
        "1.2.3"
    ));
    assert!(!release_url(&format!("{url}?redirect"), "1.2.3"));
}
