use lexdistill_storage::desktop::catalog::Catalog;
use std::{io::Read, path::Path};

pub const OWNER: &str = "student_web_01";
pub const NOW: i64 = 1798300800000;

pub fn store(path: &Path) -> Catalog {
    let data = include_bytes!("../../../lexdistill-runtime/resources/review.json.gz");
    let mut raw = Vec::new();
    flate2::read::GzDecoder::new(&data[..])
        .read_to_end(&mut raw)
        .unwrap();
    let catalog = Catalog::decode(&raw).unwrap();
    catalog.ensure_store(path, OWNER, NOW).unwrap();
    catalog
}
