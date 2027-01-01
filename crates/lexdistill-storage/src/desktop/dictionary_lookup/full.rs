//! A learner lookup records a single event. Preview lookups stay read-only.
use super::{Catalog, Language, Lookup, PrepareError};
use crate::desktop::{
    Error, changed, collected_term::limited, timestamp, vocabulary_card::trimmed,
};
use rusqlite::{Transaction, params};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    language: Language,
    query: String,
    document_id: Option<String>,
    action_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultPage {
    #[serde(flatten)]
    request: Request,
    user_id: String,
    #[serde(flatten)]
    lookup: Lookup,
    #[serde(skip_serializing_if = "Option::is_none")]
    external_lookup: Option<External>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct External {
    provider: &'static str,
    url: String,
    opens_externally: bool,
}

fn ojad(query: &str) -> External {
    use std::fmt::Write;
    let mut url = String::from("https://www.gavo.t.u-tokyo.ac.jp/ojad/search/index/word:");
    for byte in query.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            url.push(char::from(byte));
        } else {
            write!(url, "%{byte:02X}").unwrap();
        }
    }
    External {
        provider: "OJAD",
        url,
        opens_externally: true,
    }
}

impl Request {
    fn record(
        &self,
        tx: &Transaction<'_>,
        user: &str,
        lookup: &Lookup,
        now: &str,
        quote: Option<&str>,
    ) -> Result<(), Error> {
        let lang = self.language.code();
        let action = &self.action_id;
        let history = format!("dsh_local_{action}");
        let audit = format!("tocc_lookup_{action}");
        let top = lookup.entries.first();
        // Reverse searches describe a meaning, not an encounter with whichever
        // translation happened to rank first.
        #[cfg(feature = "native-dictionary")]
        let top = top.filter(|_| lookup.kind != super::MatchKind::Meaning);
        if tx
            .prepare("SELECT 1 FROM dictionary_search_history WHERE id=?1")?
            .exists([&history])?
        {
            // A recorded occurrence also binds this action to its original document and selection.
            let same_request = tx
                .prepare(
                    "SELECT 1 FROM dictionary_search_history h
                 LEFT JOIN term_occurrences o ON o.id=?5
                 WHERE h.id=?1 AND h.user_id=?2 AND h.language=?3 AND h.query=?4
                   AND (o.id IS NULL OR (o.user_id=h.user_id AND o.language=h.language
                        AND o.document_id IS ?6 AND o.quote IS ?7))",
                )?
                .exists(params![
                    history,
                    user,
                    lang,
                    self.query,
                    audit,
                    self.document_id,
                    quote
                ])?;
            if !same_request {
                return Err(Error::Stale);
            }
            return Ok(());
        }
        changed(tx.execute(
            "INSERT INTO dictionary_search_history (id,user_id,language,query,hit_count,top_entry_id,created_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7)",
            params![history,user,lang,self.query,lookup.entries.len() as i64,top.map(|e|&e.id),now],
        )?)?;
        tx.execute("DELETE FROM dictionary_search_history WHERE user_id=?1 AND language=?2
            AND rowid NOT IN (SELECT rowid FROM dictionary_search_history WHERE user_id=?1 AND language=?2 ORDER BY rowid DESC LIMIT 200)",
            params![user,lang])?;
        let Some(entry) = top else { return Ok(()) };
        if let Some(doc)=&self.document_id
            && !tx.prepare("SELECT 1 FROM documents WHERE id=?1 AND (user_id=?2 OR source_kind='curriculum_textbook')")?.exists(params![doc,user])? {
            return Ok(());
        }
        let word = limited(trimmed(&entry.headword), 64);
        let reading = limited(trimmed(entry.reading.as_deref().unwrap_or_default()), 64);
        if word.is_empty() || word.contains('\u{1}') || reading.contains('\u{1}') {
            return Err(Error::Invalid);
        }
        let key = format!("{}\u{1}{}", trimmed(&word), trimmed(&reading));
        changed(tx.execute(
            "INSERT INTO encountered_terms(user_id,language,term_key,headword,reading,status,
            exposure_count,lookup_count,read_count,first_seen_at,last_seen_at)
            VALUES(?1,?2,?3,?4,NULLIF(?5,''),'new',1,1,0,?6,?6)
            ON CONFLICT(user_id,language,term_key) DO UPDATE SET exposure_count=exposure_count+1,
                lookup_count=lookup_count+1,last_seen_at=excluded.last_seen_at",
            params![user, lang, key, word, reading, now],
        )?)?;
        changed(tx.execute("INSERT INTO term_occurrences(id,user_id,language,term_key,source,document_id,quote,created_at)
            VALUES(?1,?2,?3,?4,'lookup',?5,?6,?7)",
            params![audit,user,lang,key,self.document_id,quote,now])?)
    }
}

impl Catalog {
    pub fn full_lookup(
        &self,
        path: &Path,
        user: &str,
        request: Request,
        now_ms: i64,
    ) -> Result<ResultPage, PrepareError> {
        let quote = request.document_id.as_ref().map(|_| request.query.clone());
        self.lookup_with_quote(path, user, request, quote, now_ms)
    }

    pub(in crate::desktop) fn lookup_with_quote(
        &self,
        path: &Path,
        user: &str,
        request: Request,
        quote: Option<String>,
        now_ms: i64,
    ) -> Result<ResultPage, PrepareError> {
        let q = &request.query;
        if trimmed(q).is_empty()
            || quote.as_deref().is_some_and(|s| {
                trimmed(s).is_empty() || trimmed(s) != s || s.encode_utf16().count() > 500
            })
            || trimmed(q) != q
            || q.encode_utf16().count() > 64
            || request
                .document_id
                .as_ref()
                .is_some_and(|d| trimmed(d).is_empty() || d.encode_utf16().count() > 128)
            || !(1..=96).contains(&request.action_id.len())
            || !request
                .action_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            return Err(Error::Invalid.into());
        }
        self.checked_write(path, user, |tx| {
            let lookup = self.search_entries(tx, request.language, &request.query, 20)?;
            request.record(tx, user, &lookup, &timestamp(now_ms)?, quote.as_deref())?;
            let external_lookup = (request.language == Language::Ja && lookup.entries.is_empty())
                .then(|| ojad(&request.query));
            Ok(ResultPage {
                request,
                user_id: user.into(),
                lookup,
                external_lookup,
            })
        })
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Term {
    language: Language,
    headword: String,
    reading: String,
}

#[derive(Serialize)]
pub struct Examples {
    #[serde(flatten)]
    term: Term,
    examples: Vec<Example>,
}

#[derive(Serialize)]
struct Example {
    sentence: String,
    translation: String,
    cached: bool,
}

impl Term {
    fn key(&self) -> Result<String, Error> {
        let word = limited(trimmed(&self.headword), 64);
        let reading = limited(trimmed(&self.reading), 64);
        if word.is_empty() || word.contains('\u{1}') || reading.contains('\u{1}') {
            return Err(Error::Invalid);
        }
        Ok(format!("{}\u{1}{}", trimmed(&word), trimmed(&reading)))
    }

    fn read(&self, db: &rusqlite::Connection, key: &str) -> Result<Vec<Example>, Error> {
        let examples = db
            .prepare(
                "SELECT sentence,translation FROM term_examples
            WHERE language=?1 AND term_key=?2 ORDER BY rowid LIMIT 2",
            )?
            .query_map(params![self.language.code(), key], |r| {
                Ok(Example {
                    sentence: r.get(0)?,
                    translation: r.get(1)?,
                    cached: true,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(examples)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Generated {
    sentence: String,
    translation: String,
}

impl Catalog {
    pub fn term_examples(&self, path: &Path, term: Term) -> Result<Examples, PrepareError> {
        let key = term.key()?;
        let examples = term.read(&self.checked_reader(path)?, &key)?;
        Ok(Examples { term, examples })
    }

    pub(in crate::desktop) fn save_term_examples(
        &self,
        path: &Path,
        user: &str,
        term: Term,
        generated: Vec<Generated>,
        ms: i64,
    ) -> Result<Examples, PrepareError> {
        let key = term.key()?;
        let word = limited(trimmed(&term.headword), 64);
        let needle = word.to_lowercase();
        let invalid = |s: &str| trimmed(s) != s || s.is_empty() || s.encode_utf16().count() > 500;
        if !(1..=2).contains(&generated.len())
            || generated.iter().any(|e| {
                invalid(&e.sentence)
                    || invalid(&e.translation)
                    || !e.sentence.to_lowercase().contains(&needle)
            })
            || (generated.len() == 2 && generated[0].sentence == generated[1].sentence)
        {
            return Err(Error::Invalid.into());
        }
        self.checked_write(path,user,|tx|{
            // A concurrent generation may have won while the model was running.
            let mut examples=term.read(tx,&key)?;
            if examples.is_empty(){
                let now=timestamp(ms)?;
                for e in generated{
                    changed(tx.execute("INSERT INTO term_examples(id,language,term_key,headword,sentence,translation,source,created_at)
                    VALUES('tex_'||lower(hex(randomblob(16))),?1,?2,?3,?4,?5,'ai',?6)",
                    params![term.language.code(),key,word,e.sentence,e.translation,now])?)?;
                    examples.push(Example{sentence:e.sentence,translation:e.translation,cached:false});
                }
            }
            Ok(Examples{term,examples})
        })
    }
}
