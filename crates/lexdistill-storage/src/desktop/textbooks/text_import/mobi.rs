//! Text-only, uncompressed PalmDB books. Decode after joining the text records,
//! since a UTF-8 character can straddle their boundary. Never include images.
use super::{PrepareError, file};
use encoding_rs::{UTF_8, WINDOWS_1252};
use nom::number::complete::{be_u16, be_u32};
use std::path::Path;

type Result<T> = std::result::Result<T, PrepareError>;
const BAD: &str = "MOBI 记录表或文件头损坏，请检查文件。";
const LIMIT: usize = 20 * 1024 * 1024;
fn invalid() -> PrepareError {
    PrepareError::TextImport(BAD)
}

fn word(bytes: &[u8], pos: usize) -> Result<u16> {
    be_u16::<_, ()>(bytes.get(pos..).ok_or_else(invalid)?)
        .map(|(_, v)| v)
        .map_err(|_| invalid())
}
fn number(bytes: &[u8], pos: usize) -> Result<u32> {
    be_u32::<_, ()>(bytes.get(pos..).ok_or_else(invalid)?)
        .map(|(_, v)| v)
        .map_err(|_| invalid())
}

fn decode(data: &[u8]) -> Result<String> {
    if data.get(60..68) != Some(b"BOOKMOBI") {
        return Err(invalid());
    }
    let n = word(data, 76)? as usize;
    if !(2..=4096).contains(&n) {
        return Err(invalid());
    }
    let mut offsets = Vec::with_capacity(n + 1);
    let mut lower = 78 + n * 8;
    for i in 0..n {
        let offset = number(data, 78 + i * 8)? as usize;
        if offset < lower || offset >= data.len() {
            return Err(invalid());
        }
        offsets.push(offset);
        lower = offset + 1;
    }
    offsets.push(data.len());
    let header = &data[offsets[0]..offsets[1]];
    if header.get(16..20) != Some(b"MOBI") {
        return Err(invalid());
    }
    let length = number(header, 20)? as usize;
    if !(24..=header.len() - 16).contains(&length) {
        return Err(invalid());
    }
    let header = &header[..16 + length];
    if word(header, 12)? != 0 || (length >= 156 && number(header, 168)? != 0) {
        return Err(PrepareError::TextImport(
            "不支持加密或 DRM 保护的 MOBI/AZW 文件。",
        ));
    }
    if number(header, 36)? >= 8 || (length >= 92 && number(header, 104)? >= 8) {
        return Err(PrepareError::TextImport(
            "不支持 KF8/AZW3，请使用未加密的 EPUB。",
        ));
    }
    if word(header, 0)? != 1 {
        return Err(PrepareError::TextImport(
            "暂不支持压缩的 MOBI，请用 calibre 将未加密的书转换为 EPUB。",
        ));
    }
    if length >= 228 && word(header, 242)? != 0 {
        return Err(PrepareError::TextImport(
            "MOBI 含不支持的附加记录，请使用未加密的 EPUB。",
        ));
    }
    // Legacy imports placed the encoding at 44. A real MOBI field takes precedence.
    let encoding = match number(header, 28)? {
        0 if number(header, 36)? == 0 => number(header, 44)?,
        other => other,
    };
    let codec = match encoding {
        65001 => UTF_8,
        1252 => WINDOWS_1252,
        _ => {
            return Err(PrepareError::TextImport(
                "MOBI 编码仅支持 UTF-8 或 Windows-1252。",
            ));
        }
    };
    let count = word(header, 8)? as usize;
    if count == 0 || count >= n {
        return Err(invalid());
    }
    let body = &data[offsets[1]..offsets[count + 1]];
    let declared = number(header, 4)? as usize;
    if body.len() > LIMIT || declared > LIMIT {
        return Err(PrepareError::TextImport(
            "MOBI 正文超过 20 MB，请分册导入。",
        ));
    }
    if declared == 0 || declared > body.len() || body[declared..].iter().any(|b| *b != 0) {
        return Err(PrepareError::TextImport("MOBI 正文长度与记录不一致。"));
    }
    let raw = codec
        .decode_without_bom_handling_and_without_replacement(&body[..declared])
        .ok_or(PrepareError::TextImport("MOBI 正文编码无效。"))?;
    let text = raw
        .trim_start_matches('\u{feff}')
        .trim_end_matches('\0')
        .trim();
    if text.is_empty() || text.contains('\0') {
        return Err(PrepareError::TextImport("MOBI 正文为空或含空字符。"));
    }
    if text.starts_with('<') {
        let doc = super::document::html(text)?;
        return Ok(doc.select("body").formatted_text().to_string());
    }
    let mut lines = String::new();
    for line in text.replace("\r\n", "\n").replace('\r', "\n").lines() {
        if line.is_empty() && lines.ends_with("\n\n") {
            continue;
        }
        lines.push_str(line);
        lines.push('\n');
    }
    Ok(lines.trim_end().to_owned())
}

pub(super) fn read(path: &Path) -> Result<String> {
    let data = file::read_file(
        path,
        100 * 1024 * 1024,
        "MOBI 文件超过 100 MB，请分册导入。",
    )?;
    decode(&data)
}
