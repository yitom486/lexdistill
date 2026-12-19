use std::{env, path::PathBuf, process::Command};

fn main() {
    // Bundle the existing SQL catalog and starter cards, never a developer database.
    let script = "../scripts/review-catalog.ts";
    for input in [
        script,
        "../../../packages/storage-sqlite/src/ddl.ts",
        "../../../packages/storage-sqlite/src/migrations",
        "../../../packages/flashcards/src/starter-cards.ts",
    ] {
        println!("cargo:rerun-if-changed={input}");
    }
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("review-catalog.json");
    let status = Command::new("bun")
        .arg(script)
        .arg(out)
        .status()
        .expect("Bun is required at build time to export the desktop review catalog");
    assert!(
        status.success(),
        "failed to export the desktop review catalog"
    );
    tauri_build::build()
}
