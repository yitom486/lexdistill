//! Match a PDF without fetching unrelated books or reconstructing their contents.
use super::{Catalog, Error, PrepareError};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

#[derive(Default)]
pub(super) struct Counts {
    pub(super) lines: i64,
    pub(super) vocab: i64,
    pub(super) grammar: i64,
    pub(super) exercises: i64,
}

pub(super) fn chapter_counts(db: &Connection, id: &str) -> Result<HashMap<String, Counts>, Error> {
    // Aggregate each table separately. Joining the asset tables would multiply counts.
    let mut query = db.prepare(
        "WITH assets AS (
           SELECT chapter_id, 'line' AS kind, count(*) AS n FROM textbook_articles WHERE document_id=?1 GROUP BY chapter_id
           UNION ALL SELECT chapter_id,'line',count(*) FROM textbook_sentences WHERE document_id=?1 GROUP BY chapter_id
           UNION ALL SELECT chapter_id,'vocab',count(*) FROM textbook_vocabulary WHERE document_id=?1 GROUP BY chapter_id
           UNION ALL SELECT chapter_id,'grammar',count(*) FROM textbook_knowledge WHERE document_id=?1 GROUP BY chapter_id
           UNION ALL SELECT chapter_id,'exercise',count(*) FROM textbook_exercise_items WHERE document_id=?1 GROUP BY chapter_id
         ) SELECT chapter_id, sum(n) FILTER (WHERE kind='line'), sum(n) FILTER (WHERE kind='vocab'),
            sum(n) FILTER (WHERE kind='grammar'), sum(n) FILTER (WHERE kind='exercise')
            FROM assets GROUP BY chapter_id")?;
    let rows = query.query_map([id], |r| {
        let count = |i: usize| r.get::<_, Option<i64>>(i).map(Option::unwrap_or_default);
        Ok((
            r.get(0)?,
            Counts {
                lines: count(1)?,
                vocab: count(2)?,
                grammar: count(3)?,
                exercises: count(4)?,
            },
        ))
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub(super) fn valid_hash(fingerprint: &str) -> bool {
    fingerprint.len() == 64
        && fingerprint
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

pub(super) struct PdfMatch {
    pub(super) id: String,
    pub(super) title: String,
    pub(super) updated_at: String,
    source: String,
    chapters: Vec<Value>,
    confirmed: bool,
}

impl Catalog {
    pub fn inspect_textbook(
        &self,
        path: &Path,
        user: &str,
        fingerprint: &str,
    ) -> Result<Value, PrepareError> {
        if user.trim().is_empty() || !valid_hash(fingerprint) {
            return Err(Error::Invalid.into());
        }
        let mut db = self.checked_reader(path)?;
        let tx = db.transaction()?;
        self.check(&tx)?;
        let result = self.match_pdf(&tx, user, fingerprint)?;
        tx.commit()?;
        Ok(result)
    }

    pub(super) fn match_pdf(
        &self,
        db: &Connection,
        user: &str,
        fingerprint: &str,
    ) -> Result<Value, Error> {
        let Some(book) = self.find_pdf(db, user, fingerprint)? else {
            return Ok(
                json!({"status":"not_imported","canDirectlyUse":false,"summary":"这份 PDF 尚未导入。"}),
            );
        };
        let report = inspection(db, book)?;
        self.evidence.validate("textbookInspection", &report)?;
        Ok(report)
    }

    // Outline confirmation and duplicate detection need the book identity only.
    pub(super) fn find_pdf(
        &self,
        db: &Connection,
        user: &str,
        fingerprint: &str,
    ) -> Result<Option<PdfMatch>, Error> {
        if !valid_hash(fingerprint) {
            return Err(Error::Invalid);
        }
        // Manifest-backed documents use the stored column. Legacy books keep it in
        // their AST, alongside other document types that need not contain valid JSON.
        let mut query=db.prepare(
            "SELECT id,title,source_kind,updated_at,chapters_json,
                CASE WHEN coalesce(chapters_json,'')='' THEN ast_json END
             FROM documents WHERE (user_id=?1 OR source_kind='curriculum_textbook')
             AND CASE WHEN coalesce(chapters_json,'')<>'' THEN source_fingerprint
                      WHEN json_valid(ast_json) THEN json_extract(ast_json,'$.sourceFingerprint') END=?2
             ORDER BY updated_at DESC")?;
        let mut rows = query.query(params![user, fingerprint])?;
        while let Some(row) = rows.next()? {
            let manifest: Option<String> = row.get(4)?;
            let (chapters, confirmed) = if let Some(raw) = manifest.filter(|s| !s.is_empty()) {
                let chapters = self.evidence.parse("chapterManifest", raw)?;
                (chapters, true)
            } else {
                let Ok(ast) = self.evidence.parse("legacyTextbook", row.get(5)?) else {
                    continue;
                };
                let mut seen = HashSet::new();
                if !ast["lessons"]
                    .as_array()
                    .is_some_and(|lessons| lessons.iter().all(|l| seen.insert(&l["id"])))
                {
                    continue;
                }
                // As in the repository, only persisted chapter rows are counted.
                (json!([]), ast["outlineConfirmed"] == true)
            };
            let Value::Array(chapters) = chapters else {
                return Err(Error::Invalid);
            };
            let mut ids = HashSet::new();
            if !chapters.iter().all(|c| ids.insert(&c["id"])) {
                return Err(Error::Invalid);
            }
            return Ok(Some(PdfMatch {
                id: row.get(0)?,
                title: row.get(1)?,
                source: row.get(2)?,
                updated_at: row.get(3)?,
                chapters,
                confirmed,
            }));
        }
        Ok(None)
    }
}

struct Assets {
    total: Counts,
    ready: usize,
    passages: usize,
    details: Vec<Value>,
}

fn assets(db: &Connection, id: &str, chapters: &[Value]) -> Result<Assets, Error> {
    let mut counts = chapter_counts(db, id)?;
    let mut details = Vec::with_capacity(chapters.len());
    let mut total = Counts::default();
    let mut seen = HashSet::new();
    let (mut passages, mut ready) = (0, 0);
    for chapter in chapters {
        let key = chapter["id"].as_str().ok_or(Error::Invalid)?;
        if !seen.insert(key) {
            return Err(Error::Invalid);
        }
        let n = counts.remove(key).unwrap_or_default();
        ready += usize::from(chapter["status"] == "ready");
        passages += usize::from(n.lines > 0);
        total.lines += n.lines;
        total.vocab += n.vocab;
        total.grammar += n.grammar;
        total.exercises += n.exercises;
        details.push(json!({"lessonId":key,"title":chapter["title"],"status":chapter["status"],
            "hasPassage":n.lines>0,"lineCount":n.lines,"vocabCount":n.vocab,"grammarCount":n.grammar,
            "exerciseCount":n.exercises,"hasPreview":false,"hasSummary":false}));
    }
    Ok(Assets {
        total,
        ready,
        passages,
        details,
    })
}

pub(super) fn asset_stats(db: &Connection, id: &str, chapters: &[Value]) -> Result<Value, Error> {
    let Assets {
        total,
        ready,
        passages,
        details,
    } = assets(db, id, chapters)?;
    Ok(
        json!({"documentId":id,"lessons":chapters.len(),"readyLessons":ready,"passageLessons":passages,
        "lines":total.lines,"vocab":total.vocab,"grammar":total.grammar,"exercises":total.exercises,"lessonDetails":details}),
    )
}

fn inspection(db: &Connection, book: PdfMatch) -> Result<Value, Error> {
    let PdfMatch {
        id,
        title,
        source,
        updated_at,
        chapters,
        confirmed,
    } = book;
    let source = match source.as_str() {
        "system" | "news" | "ai_generated" | "curriculum_textbook" => source.as_str(),
        _ => "user_import",
    };
    let Assets {
        total,
        ready,
        passages,
        details,
    } = assets(db, &id, &chapters)?;
    let lessons = chapters.len();
    let assets = passages > 0 || total.vocab > 0 || total.grammar > 0 || total.exercises > 0;
    let status = if confirmed && lessons > 0 && ready == lessons {
        "ready"
    } else {
        "partial"
    };
    let summary = if confirmed && !assets {
        format!("《{title}》的目录已保存，共 {lessons} 个提取部分；正文尚未提取。")
    } else {
        format!(
            "已导入《{title}》：{ready}/{lessons} 个部分就绪，{passages} 个部分有正文、{} 个生词、{} 项语法、{} 道习题。",
            total.vocab, total.grammar, total.exercises
        )
    };
    Ok(
        json!({"status":status,"canDirectlyUse":assets,"summary":summary,"matchedDocument":{
        "documentId":id,"title":title,"displayTitle":title,"sourceKind":source,"matchKind":"file",
        "updatedAt":updated_at,"outlineConfirmed":confirmed,"hasShreddedAssets":assets,
        "lessonCount":lessons,"readyLessonCount":ready,"passageLessonCount":passages,"lineCount":total.lines,
        "vocabCount":total.vocab,"grammarCount":total.grammar,"exerciseCount":total.exercises,
        "lessonDetails":details}}),
    )
}
