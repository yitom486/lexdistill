//! Local application services. The host selects storage, threading and transport.
#![forbid(unsafe_code)]
#[cfg(feature = "anki")]
pub mod anki;
#[cfg(feature = "tutor")]
pub mod assessment;
pub mod card_formats;
pub mod curriculum;
#[cfg(feature = "dictionary")]
pub mod dictionary;
pub mod imports;
#[cfg(feature = "documents")]
pub mod pdf_worker;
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

// Cargo unifies reqwest features. With Anki's HTTPS support enabled, even
// a plain HTTP speech client needs a provider before its first build.
#[cfg(any(feature = "anki", feature = "speech"))]
fn local_client() -> reqwest::ClientBuilder {
    #[cfg(feature = "anki")]
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        // Use the same provider as the existing desktop host.
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
}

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
