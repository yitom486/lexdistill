use crate::{catalog, now};
use lexdistill_storage::desktop::card_formats::{Format, Preview, Request};
use std::path::Path;

pub fn card_formats(path: &Path) -> Result<Vec<Format>, String> {
    catalog()?
        .card_formats(path, now()?)
        .map_err(|e| e.to_string())
}

pub fn save_card_format(path: &Path, format: Format) -> Result<Format, String> {
    catalog()?
        .save_card_format(path, format, now()?)
        .map_err(|e| e.to_string())
}

pub fn reset_card_format(
    path: &Path,
    format_id: String,
    expected_version: u32,
) -> Result<Format, String> {
    catalog()?
        .reset_card_format(path, &format_id, expected_version, now()?)
        .map_err(|e| e.to_string())
}

pub fn preview_card(path: &Path, request: Request) -> Result<Preview, String> {
    catalog()?
        .preview_card(path, request)
        .map_err(|e| e.to_string())
}
