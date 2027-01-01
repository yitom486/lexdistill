//! Optional, first-party study material. No network access or implicit backfill.
//! The v1 source and entry names are permanent references for saved flashcards.
use super::{
    Catalog, Error, GroupSpec, Language, Path, PrepareError, Report, Seed, Source, Wordlists,
};
use crate::desktop::timestamp;
use rusqlite::{Connection, OptionalExtension, params};
use std::collections::HashSet;

pub const TOPICS: [&str; 8] = [
    "时间与日程",
    "出行与交通",
    "居家用品",
    "餐饮与点餐",
    "学习与工作",
    "购物与衣物",
    "自然与季节",
    "常用动作",
];
pub const PER_TOPIC: usize = 16;
pub const COUNT: usize = TOPICS.len() * PER_TOPIC;
const PREFIX: &str = "lexdistill-everyday-v1-";

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum State {
    Available,
    Installed,
    Disabled,
    Conflict,
}

fn source_id(language: Language) -> String {
    format!("{PREFIX}{}", language.code())
}

pub fn is_entry(id: &str) -> bool {
    id.starts_with(PREFIX)
}

fn source(language: Language) -> Result<Source, PrepareError> {
    let row_id = source_id(language);
    let mut words = Vec::with_capacity(COUNT);
    let mut seen = HashSet::new();
    let mut data = csv::ReaderBuilder::new()
        .delimiter(b'\t')
        .from_reader(&include_bytes!("everyday.tsv")[..]);
    for result in data.records() {
        let record = result.map_err(|_| PrepareError::Catalog)?;
        if record.len() != 6
            || record.iter().any(|s| s.is_empty() || s != s.trim())
            || TOPICS.get(words.len() / PER_TOPIC).copied() != Some(&record[0])
        {
            return Err(PrepareError::Catalog);
        }
        let english = &record[1];
        let (word, reading) = match language {
            Language::En => (english, None),
            Language::Ja => (&record[3], Some(record[4].to_owned())),
            Language::Ko => (&record[5], None),
        };
        if !english.bytes().all(|b| b.is_ascii_lowercase()) || !seen.insert(word.to_owned()) {
            return Err(PrepareError::Catalog);
        }
        words.push(Seed {
            id: format!("{row_id}:{english}"),
            headword: word.into(),
            reading,
            meanings: record[2].split('；').map(str::to_owned).collect(),
            part_of_speech: None,
        });
    }
    if words.len() != COUNT {
        return Err(PrepareError::Catalog);
    }
    Ok(Source {
        row_id,
        language,
        provider: "LexDistill".into(),
        version: "1".into(),
        source_url: "bundled:everyday-v1".into(),
        license_name: "Apache-2.0".into(),
        license_url: "https://www.apache.org/licenses/LICENSE-2.0".into(),
        attribution: "LexDistill 原创日常词汇及中文释义".into(),
        label: "LexDistill 日常核心词".into(),
        words,
    })
}

fn status(db: &Connection, lang: Language) -> Result<State, PrepareError> {
    let id = source_id(lang);
    let meta = db
        .query_row(
            "SELECT language,provider,version,entry_count,enabled,source_url
         FROM dictionary_sources WHERE id=?1",
            [&id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, i64>(4)?,
                    r.get::<_, String>(5)?,
                ))
            },
        )
        .optional()?;
    let Some((language, provider, version, n, enabled, url)) = meta else {
        return Ok(State::Available);
    };
    if language != lang.code()
        || provider != "LexDistill"
        || version != "1"
        || n != COUNT as i64
        || url != "bundled:everyday-v1"
    {
        return Ok(State::Conflict);
    }
    let rows: i64 = db.query_row(
        "SELECT COUNT(*) FROM local_dictionary_entries
         WHERE language=?1 AND source_id=?2 AND id GLOB ?3",
        params![lang.code(), id, format!("{id}:*")],
        |r| r.get(0),
    )?;
    if rows != n {
        return Ok(State::Conflict);
    }
    Ok(match enabled {
        1 => State::Installed,
        0 => State::Disabled,
        _ => State::Conflict,
    })
}

impl Catalog {
    pub fn install_core_words(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        now_ms: i64,
    ) -> Result<(), PrepareError> {
        let pack = source(lang)?;
        let now = timestamp(now_ms)?;
        self.checked_transaction(path, user, |tx| match status(tx, lang)? {
            State::Available => Wordlists::insert_sources(tx, &now, &[pack]),
            State::Installed => Ok(()),
            _ => Err(Error::Stale.into()),
        })
    }

    pub fn wordlists_with_core(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
    ) -> Result<(Report, State), PrepareError> {
        if user.trim().is_empty() {
            return Err(Error::Invalid.into());
        }
        self.checked_read(path, |tx| {
            let mut groups = self.read_groups(tx, user, lang)?;
            let mut state = status(tx, lang)?;
            if state == State::Installed {
                let id = source_id(lang);
                let spec = GroupSpec {
                    language: lang,
                    prefix: format!("{id}:"),
                    id,
                    title: "日常核心词".into(),
                    subtitle: String::new(),
                    jlpt: None,
                };
                let more = self.read_specs(tx, user, lang, &[spec])?;
                if more.first().is_some_and(|g| g.words.len() == COUNT) {
                    groups.extend(more);
                } else {
                    state = State::Conflict;
                }
            }
            Ok((
                Report {
                    user_id: user.into(),
                    language: lang,
                    groups,
                },
                state,
            ))
        })
    }
}
