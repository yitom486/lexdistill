//! Read the selected learner's vocabulary, sources and card links in one SQLite snapshot.
pub mod collection;
pub mod learning;
pub mod page;
use super::{
    Error,
    cards::{Example, Language},
    catalog::{Catalog, PrepareError},
};
use rusqlite::{Connection, params_from_iter};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashMap, path::Path};

const CARD_LINK: &str = "c.vocabulary_id=v.id AND c.user_id=v.user_id AND c.language=v.language AND c.type='VOCABULARY'";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Scope {
    #[serde(skip_serializing_if = "Option::is_none")]
    document_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    chapter_id: Option<String>,
}

impl Scope {
    fn validate(&self) -> Result<(), Error> {
        if self.document_id.as_deref() == Some("")
            || self.chapter_id.as_deref() == Some("")
            || (self.chapter_id.is_some() && self.document_id.is_none())
        {
            return Err(Error::Invalid);
        }
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    user_id: String,
    language: Language,
    scope: Scope,
    entries: Vec<Entry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    vocabulary_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    id: String,
    word: String,
    reading: String,
    language: Language,
    meaning: String,
    level: Option<String>,
    collected: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    card_id: Option<String>,
    // The shared VocabularyLearningContentSchema validates saved explanations at the IPC boundary.
    #[serde(skip_serializing_if = "Option::is_none")]
    learning: Option<Value>,
    sources: Vec<Source>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    textbook_vocabulary_id: String,
    document_id: String,
    chapter_id: String,
    book_title: String,
    chapter_title: String,
    meaning: String,
    examples: Vec<Example>,
    #[serde(skip_serializing_if = "Option::is_none")]
    part_of_speech: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    usage: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    context_note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    learning: Option<Value>,
}

// ChapterManifestSchema rejects the entire manifest when an item is incomplete.
fn chapter_titles(raw: &str) -> Option<HashMap<String, String>> {
    let chapters: Vec<Value> = serde_json::from_str(raw).ok()?;
    let positive = |v: &Value| v.as_u64().is_some_and(|n| n > 0);
    let named = |v: &Value| {
        ["id", "title"]
            .iter()
            .all(|key| v[*key].as_str().is_some_and(|s| !s.is_empty()))
    };
    let mut titles = HashMap::new();
    for c in chapters {
        if !named(&c)
            || !positive(&c["order"])
            || !matches!(c["status"].as_str(), Some("pending" | "ready" | "failed"))
            || c.get("kind")
                .is_some_and(|v| !matches!(v.as_str(), Some("lesson" | "section")))
            || !["startPage", "endPage"]
                .iter()
                .all(|k| c.get(*k).is_some_and(|v| v.is_null() || positive(v)))
            || c.as_object()?.keys().any(|k| {
                !matches!(
                    k.as_str(),
                    "id" | "title"
                        | "order"
                        | "status"
                        | "kind"
                        | "startPage"
                        | "endPage"
                        | "tocEntries"
                )
            })
        {
            return None;
        }
        if let Some(toc) = c.get("tocEntries") {
            let rows = toc.as_array()?;
            if rows.is_empty()
                || rows.iter().any(|row| {
                    !named(row)
                        || !positive(&row["startPage"])
                        || !matches!(
                            row["level"].as_str(),
                            Some("unit" | "chapter" | "lesson" | "section" | "session")
                        )
                        || row.get("endPage").is_some_and(|v| !positive(v))
                        || row.get("parentId").is_some_and(|v| !v.is_string())
                })
            {
                return None;
            }
        }
        titles.insert(c["id"].as_str()?.into(), c["title"].as_str()?.into());
    }
    Some(titles)
}

fn sources(
    db: &Connection,
    user: &str,
    language: Language,
    scope: &Scope,
    word_id: Option<&str>,
) -> Result<HashMap<String, Vec<Source>>, PrepareError> {
    // Fetch the manifest once per book, without loading its content or AST.
    let book_filter = if scope.document_id.is_some() {
        " AND id=?3"
    } else {
        ""
    };
    let book_word = if word_id.is_some() {
        " AND t.vocabulary_id=?"
    } else {
        ""
    };
    let mut books = db.prepare(&format!(
        "SELECT id,title,chapters_json FROM documents d
        WHERE user_id=?1 AND language=?2{book_filter}
        AND EXISTS (SELECT 1 FROM textbook_vocabulary t WHERE t.document_id=d.id{book_word})"
    ))?;
    let mut rows = books.query(params_from_iter(
        [user, language.code()]
            .into_iter()
            .chain(scope.document_id.as_deref())
            .chain(word_id),
    ))?;
    let chapter_filter = if scope.chapter_id.is_some() {
        " AND chapter_id=?2"
    } else {
        ""
    };
    let item_filter = if word_id.is_some() {
        " AND vocabulary_id=?"
    } else {
        ""
    };
    let mut contexts = db.prepare(&format!(
        "SELECT id,chapter_id,vocabulary_id,meaning,part_of_speech,usage_notes,
        context_note,examples_json,source,learning_json FROM textbook_vocabulary
        WHERE document_id=?1{chapter_filter}{item_filter} ORDER BY chapter_id,ord"
    ))?;
    let mut result: HashMap<String, Vec<Source>> = HashMap::new();
    while let Some(book) = rows.next()? {
        let document_id: String = book.get(0)?;
        let book_title: String = book.get(1)?;
        let titles = book
            .get::<_, Option<String>>(2)?
            .as_deref()
            .and_then(chapter_titles)
            .unwrap_or_default();
        let mut items = contexts.query(params_from_iter(
            std::iter::once(document_id.as_str())
                .chain(scope.chapter_id.as_deref())
                .chain(word_id),
        ))?;
        while let Some(item) = items.next()? {
            let chapter_id: String = item.get(1)?;
            let optional = |i: usize| {
                item.get::<_, Option<String>>(i)
                    .map(|s| s.filter(|v| !v.is_empty()))
            };
            result.entry(item.get(2)?).or_default().push(Source {
                textbook_vocabulary_id: item.get(0)?,
                document_id: document_id.clone(),
                book_title: book_title.clone(),
                chapter_title: titles
                    .get(&chapter_id)
                    .cloned()
                    .unwrap_or_else(|| "章节".into()),
                chapter_id,
                meaning: item.get(3)?,
                part_of_speech: optional(4)?,
                usage: optional(5)?,
                context_note: optional(6)?,
                examples: serde_json::from_str(&item.get::<_, String>(7)?).unwrap_or_default(),
                learning: optional(9)?.and_then(|s| serde_json::from_str(&s).ok()),
                source: optional(8)?.filter(|s| matches!(s.as_str(), "AI" | "TEXTBOOK")),
            });
        }
    }
    Ok(result)
}

impl Catalog {
    pub fn vocabulary(
        &self,
        path: &Path,
        user: &str,
        language: Language,
        scope: Scope,
    ) -> Result<Report, PrepareError> {
        self.read_vocabulary(path, user, language, scope, None)
    }
    pub(super) fn word(
        &self,
        path: &Path,
        user: &str,
        language: Language,
        id: String,
    ) -> Result<Report, PrepareError> {
        if id.trim().is_empty() {
            return Err(Error::Invalid.into());
        }
        self.read_vocabulary(
            path,
            user,
            language,
            Scope {
                document_id: None,
                chapter_id: None,
            },
            Some(id),
        )
    }

    fn read_vocabulary(
        &self,
        path: &Path,
        user: &str,
        language: Language,
        scope: Scope,
        vocabulary_id: Option<String>,
    ) -> Result<Report, PrepareError> {
        scope.validate()?;
        if user.is_empty() {
            return Err(Error::Invalid.into());
        }
        let mut db = self.checked_reader(path)?;
        let tx = db.transaction()?;
        let mut contexts = sources(&tx, user, language, &scope, vocabulary_id.as_deref())?;
        let mut entries = Vec::new();
        if scope.document_id.is_none() || !contexts.is_empty() {
            // Restrict the dictionary before decoding entries or joining cards. Only
            // sources from a document owned by this learner can populate contexts.
            let filter = if vocabulary_id.is_some() {
                " AND v.id=?3"
            } else if scope.chapter_id.is_some() {
                " AND v.id IN (SELECT vocabulary_id FROM textbook_vocabulary WHERE document_id=?3 AND chapter_id=?4)"
            } else if scope.document_id.is_some() {
                " AND v.id IN (SELECT vocabulary_id FROM textbook_vocabulary WHERE document_id=?3)"
            } else {
                ""
            };
            let mut stmt = tx.prepare(&format!(
                "SELECT v.id,v.word,v.reading,v.meaning,v.jlpt_level,v.learning_json,c.id
                FROM global_vocabulary v LEFT JOIN flashcards c
                ON {CARD_LINK}
                WHERE v.user_id=?1 AND v.language=?2{filter} ORDER BY v.word,v.reading"
            ))?;
            let mut rows = stmt.query(params_from_iter(
                [user, language.code()]
                    .into_iter()
                    .chain(scope.document_id.as_deref())
                    .chain(scope.chapter_id.as_deref())
                    .chain(vocabulary_id.as_deref()),
            ))?;
            while let Some(row) = rows.next()? {
                let id: String = row.get(0)?;
                let sources = contexts.remove(&id).unwrap_or_default();
                if scope.document_id.is_some() && sources.is_empty() {
                    continue;
                }
                let card_id: Option<String> = row.get(6)?;
                entries.push(Entry {
                    id,
                    word: row.get(1)?,
                    reading: row.get(2)?,
                    language,
                    meaning: row.get(3)?,
                    level: row.get(4)?,
                    learning: row
                        .get::<_, Option<String>>(5)?
                        .and_then(|s| serde_json::from_str(&s).ok()),
                    collected: card_id.is_some(),
                    card_id,
                    sources,
                });
            }
        }
        tx.commit()?;
        Ok(Report {
            user_id: user.into(),
            language,
            scope,
            entries,
            vocabulary_id,
        })
    }
}
