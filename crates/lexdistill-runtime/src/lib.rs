//! Local application services. The host selects storage, threading and transport.
#![forbid(unsafe_code)]
pub mod card_formats;
pub mod curriculum;
pub mod imports;
pub mod pipe;
pub mod practice;
pub mod review;
#[cfg(feature = "documents")]
pub mod scan;
pub mod tts;
#[cfg(feature = "tutor")]
pub mod tutor;

use flate2::read::GzDecoder;
use lexdistill_storage::desktop::catalog::{Catalog, PrepareError};
use std::io::Read;
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

pub const OWNER: &str = "student_web_01";

pub fn catalog_bytes() -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    GzDecoder::new(&include_bytes!("../resources/review.json.gz")[..]).read_to_end(&mut bytes)?;
    Ok(bytes)
}

pub fn catalog() -> Result<&'static Catalog, String> {
    static DATA: OnceLock<Result<Catalog, PrepareError>> = OnceLock::new();
    DATA.get_or_init(|| {
        let bytes = catalog_bytes().map_err(|_| PrepareError::Catalog)?;
        Catalog::decode(&bytes)
    })
    .as_ref()
    .map_err(|_| "本地复习资源异常，请重新安装应用。".into())
}

pub fn now() -> Result<i64, String> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|t| t.as_millis() as i64)
        .map_err(|_| "请检查系统时间。".into())
}
