//! Verify a local SQLite snapshot independently of the desktop application.
use lexdistill_storage::{replay, snapshot};
use std::path::PathBuf;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args_os().skip(1).map(PathBuf::from);
    let source = args.next().ok_or("missing source")?;
    let target = args.next().ok_or("missing restore destination")?;
    let dir = tempfile::tempdir()?;
    let copy = dir.path().join("snapshot.db");
    snapshot::backup(&source, &copy)?;
    snapshot::restore_to_new(&copy, &target)?;
    assert_eq!(replay::verify_reviews(&target, "smoke_fsrs")?, 2);
    Ok(())
}
