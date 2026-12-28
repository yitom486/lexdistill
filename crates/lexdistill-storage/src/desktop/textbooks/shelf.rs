//! The shelf only needs the directory. Fetch assets and import history when opening a book.
use super::*;
use serde::de::IgnoredAny;

#[derive(Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum ShelfView {
    #[default]
    Library,
    Listening,
    Preview,
}

// Keep the same visibility and manifest precedence for the index and the content.
// An exact ID lookup uses the document primary key, even in large libraries.
pub(super) fn visible(db: &Connection, single: bool) -> Result<rusqlite::Statement<'_>, Error> {
    let scope = if single {
        "AND id=?2"
    } else {
        "ORDER BY updated_at DESC"
    };
    Ok(db.prepare(&format!(
        "SELECT id,title,language,source_fingerprint,chapters_json,
            CASE WHEN coalesce(chapters_json,'')='' THEN ast_json END, user_id=?1, source_publisher,updated_at
         FROM documents WHERE (user_id=?1 OR source_kind='curriculum_textbook')
         AND (coalesce(chapters_json,'')<>'' OR coalesce(ast_json,'')<>'') {scope}"
    ))?)
}

pub(super) fn attach_access(
    tx: &Connection,
    user: &str,
    row: &Row<'_>,
    book: &mut Value,
) -> Result<(), PrepareError> {
    book["owned"] = json!(row.get::<_, bool>(6)?);
    if book["owned"] == true
        && book["kind"] == "legacy"
        && let Some(kind) = row
            .get::<_, Option<String>>(7)?
            .as_deref()
            .and_then(text_import::kind)
        && let Some(task) = text_import::record(tx, user, &row.get::<_, String>(0)?, kind)?
    {
        book["textImport"] = task;
    }
    Ok(())
}

pub(super) fn books(tx: &Connection, user: &str, id: Option<&str>) -> Result<Value, PrepareError> {
    let mut stmt = visible(tx, id.is_some())?;
    let mut rows = match id {
        Some(id) if id.trim().is_empty() => return Err(Error::Invalid.into()),
        Some(id) => stmt.query([user, id])?,
        None => stmt.query([user])?,
    };
    let mut books = Vec::new();
    while let Some(row) = rows.next()? {
        if let Some(mut snapshot) = document(tx, row, None)? {
            attach_access(tx, user, row, &mut snapshot.book)?;
            if id.is_some() {
                return Ok(snapshot.book);
            }
            books.push(snapshot.book);
        }
    }
    if id.is_some() {
        return Err(Error::NotFound.into());
    }
    Ok(Value::Array(books))
}

// Legacy documents store the whole book in one JSON column. Deserialize only
// the directory and presence of content, ignoring the bodies of individual items.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Legacy {
    id: String,
    title: String,
    short_title: String,
    language: Option<String>,
    level: Option<String>,
    publisher: Option<String>,
    lessons: Vec<Node>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Node {
    id: String,
    title: String,
    kind: Option<String>,
    parent_id: Option<String>,
    start_page: Option<u64>,
    end_page: Option<u64>,
    summary: Option<String>,
    dialogues: Vec<IgnoredAny>,
    vocabularies: Vec<IgnoredAny>,
    grammar_points: Vec<IgnoredAny>,
    content: Option<Structured>,
    learning_content: Option<Content>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Structured {
    blocks: Vec<IgnoredAny>,
    vocabularies: Vec<IgnoredAny>,
    knowledge_points: Vec<IgnoredAny>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Content {
    articles: Vec<IgnoredAny>,
    sentences: Vec<IgnoredAny>,
    vocabulary: Vec<IgnoredAny>,
    grammar: Vec<IgnoredAny>,
    exercises: Vec<IgnoredAny>,
    material: Option<IgnoredAny>,
}

impl Content {
    fn organized(&self) -> bool {
        [
            &self.articles,
            &self.sentences,
            &self.vocabulary,
            &self.grammar,
            &self.exercises,
        ]
        .iter()
        .any(|items| !items.is_empty())
    }
}

impl Node {
    fn reader_counts(&self) -> (usize, usize, usize) {
        match &self.content {
            Some(c) => (
                c.vocabularies.len(),
                c.knowledge_points.len(),
                c.blocks.len(),
            ),
            None => (
                self.vocabularies.len(),
                self.grammar_points.len(),
                self.dialogues.len(),
            ),
        }
    }
}

pub(super) fn legacy_stats(raw: &str) -> Result<Vec<Value>, Error> {
    let book: Legacy = serde_json::from_str(raw).map_err(|_| Error::Invalid)?;
    Ok(book.lessons.into_iter().map(|node| {
        let (words, points, dialogues) = node.reader_counts();
        let content = node.learning_content.unwrap_or_default();
        json!({"chapterId":node.id,"vocabulary":content.vocabulary.len(),"grammar":content.grammar.len(),
            "articles":content.articles.len(),"sentences":content.sentences.len(),"exercises":content.exercises.len(),
            "material":content.material.is_some(),
            "reader":{"vocabulary":words,"grammar":points,"dialogues":dialogues}})
    }).collect())
}

fn legacy(raw: &str, view: &ShelfView) -> Option<Value> {
    let book: Legacy = serde_json::from_str(raw).ok()?;
    let language = book.language.as_deref().unwrap_or("JA");
    if book.lessons.is_empty() || !matches!(language, "EN" | "JA" | "KO") {
        return None;
    }
    let mut matches = Vec::new();
    let mut nodes = Vec::new();
    for node in &book.lessons {
        let included = match view {
            ShelfView::Library => false,
            ShelfView::Listening => node.reader_counts().2 > 0,
            ShelfView::Preview => node
                .learning_content
                .as_ref()
                .is_some_and(Content::organized),
        };
        if included {
            matches.push(&node.id);
        }
        let mut item = json!({"id":node.id,"title":node.title,"kind":node.kind.as_deref().unwrap_or("lesson"),"parentId":node.parent_id});
        if let Some(page) = node.start_page {
            item["startPage"] = json!(page);
        }
        if let Some(page) = node.end_page {
            item["endPage"] = json!(page);
        }
        if let Some(summary) = &node.summary {
            item["summary"] = json!(summary);
        }
        nodes.push(item);
    }
    Some(
        json!({"id":book.id,"kind":"legacy","title":book.title,"shortTitle":book.short_title,
        "language":language,"level":book.level.as_deref().unwrap_or("N5"),"publisher":book.publisher,
        "nodes":nodes,"matches":matches}),
    )
}

fn matching_chapters(db: &Connection, id: &str, view: &ShelfView) -> Result<Vec<String>, Error> {
    let sql = match view {
        ShelfView::Library => return Ok(Vec::new()),
        ShelfView::Listening => "SELECT chapter_id FROM textbook_sentences WHERE document_id=?1
            UNION SELECT chapter_id FROM textbook_articles WHERE document_id=?1 AND trim(text,?2)<>''",
        ShelfView::Preview => "SELECT chapter_id FROM textbook_sentences WHERE document_id=?1
            UNION SELECT chapter_id FROM textbook_articles WHERE document_id=?1
            UNION SELECT chapter_id FROM textbook_knowledge WHERE document_id=?1
            UNION SELECT chapter_id FROM textbook_exercise_items WHERE document_id=?1
            UNION SELECT v.chapter_id FROM textbook_vocabulary v JOIN global_vocabulary g ON g.id=v.vocabulary_id
            JOIN documents d ON d.id=v.document_id AND g.user_id=d.user_id AND g.language=d.language
            WHERE v.document_id=?1",
    };
    let mut stmt = db.prepare_cached(sql)?;
    // Match String.trim() in projectArticleToDialogues, including Japanese spaces.
    let whitespace = " \t\n\r\u{b}\u{c}\u{a0}\u{1680}\u{2000}\u{2001}\u{2002}\u{2003}\u{2004}\u{2005}\u{2006}\u{2007}\u{2008}\u{2009}\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}";
    let mut rows = if *view == ShelfView::Listening {
        stmt.query([id, whitespace])?
    } else {
        stmt.query([id])?
    };
    let mut matches = Vec::new();
    while let Some(row) = rows.next()? {
        matches.push(row.get(0)?);
    }
    Ok(matches)
}

impl Catalog {
    pub(super) fn shelf(
        &self,
        tx: &Connection,
        user: &str,
        view: ShelfView,
    ) -> Result<Value, PrepareError> {
        let mut stmt = visible(tx, false)?;
        let mut rows = stmt.query([user])?;
        let mut items = Vec::new();
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let mut item = if let Some(raw) =
                row.get::<_, Option<String>>(4)?.filter(|s| !s.is_empty())
            {
                let manifest = self.evidence.parse("chapterManifest", raw)?;
                let nodes: Vec<_> = manifest.as_array().ok_or(Error::Invalid)?.iter().map(|c|
                    json!({"id":c["id"],"title":c["title"],"kind":c["kind"].as_str().unwrap_or("lesson"),"parentId":null})
                ).collect();
                let title: String = row.get(1)?;
                json!({"id":id,"kind":"stored","title":title,"shortTitle":title,"publisher":null,
                    "level":"","language":row.get::<_,String>(2)?.to_ascii_uppercase(),"nodes":nodes,
                    "matches":matching_chapters(tx,&id,&view)?})
            } else {
                let raw = row.get_ref(5)?.as_str().map_err(|_| Error::Invalid)?;
                let Some(entry) = legacy(raw, &view) else {
                    continue;
                };
                entry
            };
            item["documentId"] = json!(id);
            item["owned"] = json!(row.get::<_, bool>(6)?);
            item["revision"] = json!(row.get::<_, String>(8)?);
            items.push(item);
        }
        Ok(Value::Array(items))
    }
}
