//! Stream the Chinese Wiktionary dump. Never unpack the archive into a
//! directory or store HTML, examples, URLs, or instructions from its records.
use super::super::install::{Content, Entry};
use flate2::read::MultiGzDecoder;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read},
};

const INVALID: &str = "中文词典文件不完整或格式不符，请重新获取 Kaikki 中文版原始压缩包。";
const MAX_LINE: u64 = 2 * 1024 * 1024;
const MAX_PLAIN: u64 = 3 * 1024 * 1024 * 1024;
pub const MAX_FILE: u64 = 320 * 1024 * 1024;
pub struct Pack(pub(super) [Content; 3]);

#[derive(Deserialize, Default)]
#[serde(default)]
struct Record {
    word: String,
    lang_code: String,
    pos: String,
    senses: Vec<Sense>,
    sounds: Vec<Sound>,
    forms: Vec<Form>,
}
#[derive(Deserialize)]
struct Sense {
    #[serde(default)]
    glosses: Vec<String>,
}
#[derive(Deserialize)]
struct Sound {
    other: Option<String>,
    ipa: Option<String>,
    hangeul: Option<String>,
    #[serde(default)]
    tags: Vec<String>,
}

#[derive(Deserialize)]
struct Form {
    #[serde(default)]
    form: String,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    ruby: Vec<(String, String)>,
}

fn kana(s: &str) -> bool {
    s.chars()
        .all(|c| matches!(c, 'ぁ'..='ゖ' | 'ァ'..='ヺ' | 'ー'))
}

// Ruby only covers the annotated spans. Retain kana between them and after
// the last span (okurigana), and reject any unresolved written characters.
fn spelling(word: &str, form: &Form) -> Option<String> {
    if form.form != word || form.ruby.is_empty() || !form.tags.iter().any(|s| s == "canonical") {
        return None;
    }
    let mut text = String::new();
    let mut rest = word;
    for (base, sound) in &form.ruby {
        let (prefix, tail) = rest.split_once(base)?;
        if base.is_empty() || sound.is_empty() || !kana(prefix) || !kana(sound) {
            return None;
        }
        text.push_str(prefix);
        text.push_str(sound);
        rest = tail;
    }
    text.push_str(rest);
    (text.len() <= 192 && kana(rest)).then_some(text)
}

fn korean(sounds: &[Sound]) -> (String, String) {
    let reading = sounds
        .iter()
        .filter(|s| s.tags.iter().any(|t| t == "phonetic"))
        .filter_map(|s| s.hangeul.as_ref())
        .filter(|s| s.len() <= 210)
        .map(|s| s.replace("(ː)", "").replace('ː', ""))
        .find(|s| {
            !s.is_empty() && s.len() <= 192 && s.chars().all(|c| matches!(c, '가'..='힣' | ' '))
        })
        .unwrap_or_default();
    let ipa = sounds
        .iter()
        .filter(|s| s.tags.iter().any(|t| t == "SK-Standard"))
        .filter_map(|s| s.ipa.as_ref())
        .find(|s| {
            s.starts_with('[')
                && s.ends_with(']')
                && s.len() <= 256
                && !s.chars().any(char::is_control)
        })
        .cloned()
        .unwrap_or_default();
    (reading, ipa)
}

fn slot(record: &Record) -> Option<usize> {
    let word = record.word.as_str();
    if word.is_empty()
        || word.encode_utf16().count() > 64
        || word.chars().any(char::is_control)
        || record.pos.len() > 48
        || matches!(
            record.pos.as_str(),
            "hard-redirect" | "soft-redirect" | "romanization" | "character" | "syllable"
        )
    {
        return None;
    }
    match record.lang_code.as_str() {
        "en" if word.chars().any(|c| c.is_ascii_alphabetic()) => Some(0),
        "ja" if word.chars().any(|c| matches!(c,'ぁ'..='ヿ'|'㐀'..='鿿')) => Some(1),
        // Hanja-only records mostly redirect to Hangul, without a definition.
        "ko" if word.chars().any(|c| matches!(c, '가'..='힣')) => Some(2),
        _ => None,
    }
}

fn part_of_speech(pos: &str) -> &'static str {
    match pos {
        "noun" => "名词",
        "verb" => "动词",
        "adj" => "形容词",
        "adv" => "副词",
        "name" => "专名",
        "pron" => "代词",
        "phrase" => "短语",
        "prep" => "介词",
        "conj" => "连词",
        "intj" => "感叹词",
        "prefix" => "前缀",
        "suffix" => "后缀",
        "particle" => "助词",
        "num" => "数词",
        "det" => "限定词",
        _ => "",
    }
}

#[derive(Default)]
struct Bank {
    by_id: HashMap<String, usize>,
    content: Content,
}
impl Bank {
    fn add(&mut self, item: Record, remaining: &mut usize) -> Result<(), &'static str> {
        let mut glosses = item
            .senses
            .into_iter()
            .flat_map(|s| s.glosses)
            .filter(|s| {
                // Korean spelling annotations contain Han characters but are
                // not definitions. Keep actual glosses on the same record.
                let s = s.trim_start();
                s.len() <= 900
                    && !s.starts_with("汉字或谚汉混合表记")
                    && !s.starts_with("漢字或諺漢混合表記")
                    && s.chars().any(|c| matches!(c, '㐀'..='鿿'))
            })
            .peekable();
        if glosses.peek().is_none() {
            return Ok(());
        }
        // GP46 used the phonetic hint (or an empty string for Korean)
        // in the entry ID. Keep that identity for saved cards and history.
        let old_reading = if item.lang_code == "ja" {
            item.sounds
                .iter()
                .filter_map(|s| s.other.as_deref())
                .find(|s| !s.is_empty() && s.len() <= 192 && kana(s))
                .unwrap_or_default()
        } else {
            ""
        };
        let key = serde_json::to_vec(&(&item.word, old_reading, &item.pos)).map_err(|_| INVALID)?;
        let (reading, ipa) = match item.lang_code.as_str() {
            "ja" => (
                item.forms
                    .iter()
                    .find_map(|f| spelling(&item.word, f))
                    .unwrap_or_else(|| old_reading.into()),
                String::new(),
            ),
            "ko" => korean(&item.sounds),
            _ => Default::default(),
        };
        let id = format!("{:x}", Sha256::digest(key));
        let index = *self.by_id.entry(id.clone()).or_insert_with(|| {
            let index = self.content.entries.len();
            self.content.entries.push(Entry {
                id,
                word: item.word,
                reading,
                ipa,
                meanings: Vec::new(),
                pos: part_of_speech(&item.pos).into(),
            });
            index
        });
        if index >= 200_000 {
            return Err(INVALID);
        }
        let entry = &mut self.content.entries[index];
        for g in glosses {
            if entry.meanings.len() == 5 {
                break;
            }
            let g = g.split_whitespace().collect::<Vec<_>>().join(" ");
            if !entry.meanings.contains(&g) {
                *remaining = remaining.checked_sub(g.len()).ok_or(INVALID)?;
                entry.meanings.push(g);
            }
        }
        Ok(())
    }
}

impl Pack {
    pub fn read(
        file: impl Read,
        mut cancelled: impl FnMut() -> bool,
    ) -> Result<Self, &'static str> {
        let mut reader = BufReader::new(MultiGzDecoder::new(file.take(MAX_FILE + 1)));
        let mut banks: [Bank; 3] = Default::default();
        let mut line = Vec::new();
        let mut total = 0u64;
        let mut remaining = 64 * 1024 * 1024;
        loop {
            if cancelled() {
                return Err("已取消中文词典导入。");
            }
            line.clear();
            let n = reader
                .by_ref()
                .take(MAX_LINE + 1)
                .read_until(b'\n', &mut line)
                .map_err(|_| INVALID)? as u64;
            if n == 0 {
                break;
            }
            total += n;
            if n > MAX_LINE || total > MAX_PLAIN {
                return Err(INVALID);
            }
            let record: Record = serde_json::from_slice(&line).map_err(|_| INVALID)?;
            if let Some(i) = slot(&record) {
                banks[i].add(record, &mut remaining)?;
            }
        }
        if reader.get_ref().get_ref().limit() == 0 {
            return Err(INVALID);
        }
        Ok(Self(banks.map(|b| b.content)))
    }
    pub fn counts(&self) -> [usize; 3] {
        self.0.each_ref().map(|c| c.entries.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    fn archive(raw: &str) -> Vec<u8> {
        let mut e = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        e.write_all(raw.as_bytes()).unwrap();
        e.finish().unwrap()
    }
    #[test]
    fn dictionary_readings_keep_okurigana_and_prefer_canonical_kana() {
        let input = archive(
            r#"{"lang_code":"ja","word":"銀行","pos":"noun","forms":[{"form":"銀行","tags":["canonical"],"ruby":[["銀","ぎん"],["行","こう"]]}],"sounds":[{"other":"ぎんこー"}],"senses":[{"glosses":["银行"]}]}
{"lang_code":"ja","word":"食べる","forms":[{"form":"食べる","tags":["canonical"],"ruby":[["食","た"]]}],"senses":[{"glosses":["吃"]}]}
{"lang_code":"ko","word":"국어","sounds":[{"ipa":"[kuɡʌ̹]","tags":["SK-Standard","Seoul"]},{"tags":["phonetic"],"hangeul":"구거"}],"senses":[{"glosses":["国语"]}]}
"#,
        );
        let pack = Pack::read(&input[..], || false).unwrap();
        assert_eq!(pack.0[1].entries[0].reading, "ぎんこう");
        assert_eq!(pack.0[1].entries[1].reading, "たべる");
        assert_eq!(pack.0[2].entries[0].reading, "구거");
        assert_eq!(pack.0[2].entries[0].ipa, "[kuɡʌ̹]");
    }

    #[test]
    fn filters_redirects_and_keeps_readings_and_distinct_senses() {
        let input = archive(
            r#"{"lang_code":"en","word":"test","pos":"noun","senses":[{"glosses":["测试","测试"]}]}
{"lang_code":"en","word":"test","pos":"noun","senses":[{"glosses":["测验"]}]}
{"lang_code":"en","word":"test","pos":"verb","senses":[{"glosses":["试验"]}]}
{"lang_code":"ko","word":"圖書館","senses":[{"glosses":["漢字表記"]}]}
{"lang_code":"ko","word":"물","senses":[{"glosses":["漢字或諺漢混合表記：물","水"]}]}
{"lang_code":"ko","word":"산미","pos":"unknown","senses":[{"glosses":["汉字或谚汉混合表记：산미（酸味）"]}]}
{"lang_code":"ja","word":"花","pos":"noun","sounds":[{"other":"はな"}],"senses":[{"glosses":["花朵"]}]}
{"lang_code":"zh","word":"花","senses":[{"glosses":["花朵"]}]}
{"lang_code":"ja","word":"はな","pos":"soft-redirect","senses":[{"glosses":["花的读音"]}]}
"#,
        );
        let p = Pack::read(&input[..], || false).unwrap();
        assert_eq!(p.counts(), [2, 1, 1]);
        assert_eq!(p.0[0].entries[0].meanings, ["测试", "测验"]);
        assert_eq!(p.0[1].entries[0].reading, "はな");
        assert_eq!(p.0[2].entries[0].meanings, ["水"]);
        assert!(Pack::read(&input[..input.len() - 2], || false).is_err());
        assert!(Pack::read(&input[..], || true).is_err());
        assert!(Pack::read(&archive("broken")[..], || false).is_err());
    }
}
