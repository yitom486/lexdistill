//! Read live source rows, including edits not yet reflected in the search index.
use super::{Connection, Error, Value, json, study};
use rusqlite::params;
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Filter {
    language: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    document_id: Option<String>,
    limit: i64,
    offset: i64,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Search,
    Exact,
    Discover,
    Windows,
    Explore,
}

const VISIBLE: &str = "WITH visible AS (
    SELECT id,title,language,source_kind,updated_at FROM documents
    WHERE (user_id=?1 OR source_kind='curriculum_textbook') AND language=?2
      AND (?3 IS NULL OR source_kind=?3) AND (?4 IS NULL OR id=?4)
)";

pub(super) fn matches_source(
    db: &Connection,
    user: &str,
    language: &str,
    document_id: String,
    reference: &str,
    quote: &str,
) -> Result<bool, Error> {
    let filter = Filter {
        language: language.into(),
        source_kind: None,
        document_id: Some(document_id),
        limit: 1,
        offset: 0,
    };
    let data = filter.read(db, user, Mode::Exact, quote)?;
    let first = &data["rows"][0];
    Ok(first["ref"] == reference
        && first["excerpt"]
            .as_str()
            .is_some_and(|text| text.contains(quote)))
}

impl Filter {
    pub(super) fn read(
        &self,
        db: &Connection,
        user: &str,
        mode: Mode,
        query: &str,
    ) -> Result<Value, Error> {
        study::page(self.limit, self.offset)?;
        let len = query.encode_utf16().count();
        let valid = match mode {
            Mode::Search => (1..=100).contains(&len),
            Mode::Exact => {
                (3..=360).contains(&len)
                    && self.document_id.is_some()
                    && self.limit == 1
                    && self.offset == 0
            }
            Mode::Discover => len <= 100,
            Mode::Windows => (1..=80).contains(&len) && self.limit <= 8 && self.offset == 0,
            Mode::Explore => len == 0 && self.limit <= 8 && self.offset == 0,
        };
        if !valid
            || !matches!(self.language.as_str(), "ja" | "en" | "ko")
            || self
                .document_id
                .as_ref()
                .is_some_and(|id| id.trim().is_empty() || id.encode_utf16().count() > 256)
            || self
                .source_kind
                .as_ref()
                .is_some_and(|source| source.trim().is_empty())
        {
            return Err(Error::Invalid);
        }
        let args = params![
            user,
            self.language,
            self.source_kind,
            self.document_id,
            query,
            self.limit,
            self.offset
        ];
        let rows = if mode == Mode::Discover {
            points(db, args, query)?
        } else {
            sources(db, args, mode)?
        };
        Ok(json!({"filter":self,"mode":mode,"query":query,"rows":rows}))
    }
}

fn sources(
    db: &Connection,
    args: &[&dyn rusqlite::ToSql],
    mode: Mode,
) -> Result<Vec<Value>, Error> {
    // SQLite substr counts characters, including one per supplementary code point.
    let (before, size) = if mode == Mode::Windows {
        (360, 1080)
    } else {
        (100, 540)
    };
    let needle = match mode {
        Mode::Exact => "instr(body,?5)",
        Mode::Explore => "1",
        _ => "instr(lower(body),lower(?5))",
    };
    let edges = if mode == Mode::Windows {
        format!(",{needle}>{before}+1,length(substr(body,max(1,{needle}-{before})+{size},1))>0")
    } else {
        String::new()
    };
    let mut stmt=db.prepare(&format!("{VISIBLE},
      sources(doc,chapter,kind,ref,body) AS (
        SELECT d.id,NULL,'document',d.id,d.content FROM documents d JOIN visible v ON v.id=d.id
        UNION ALL SELECT a.document_id,a.chapter_id,'article',a.id,a.text
          FROM textbook_articles a JOIN visible v ON v.id=a.document_id
        UNION ALL SELECT s.document_id,s.chapter_id,'sentence',s.id,s.text
          FROM textbook_sentences s JOIN visible v ON v.id=s.document_id
        UNION ALL SELECT k.document_id,k.chapter_id,'knowledge',k.id,k.title||char(10)||k.explanation
          FROM textbook_knowledge k JOIN visible v ON v.id=k.document_id
      )
      SELECT v.id,v.title,v.language,v.source_kind,s.chapter,s.kind,s.ref,
        substr(body,max(1,{needle}-{before}),{size}){edges}
      FROM sources s JOIN visible v ON v.id=s.doc
      WHERE {needle}>0 ORDER BY v.updated_at DESC,v.id,s.kind,s.ref LIMIT ?6 OFFSET ?7"))?;
    let rows = stmt.query_map(args, |r| {
        let mut item = json!({"documentId":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,
            "language":r.get::<_,String>(2)?,"sourceKind":r.get::<_,String>(3)?,
            "chapterId":r.get::<_,Option<String>>(4)?,"kind":r.get::<_,String>(5)?,
            "ref":r.get::<_,String>(6)?,"excerpt":r.get::<_,String>(7)?});
        if mode == Mode::Windows {
            item["clippedStart"] = json!(r.get::<_, bool>(8)?);
            item["clippedEnd"] = json!(r.get::<_, bool>(9)?);
        }
        Ok(item)
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

fn points(
    db: &Connection,
    args: &[&dyn rusqlite::ToSql],
    query: &str,
) -> Result<Vec<Value>, Error> {
    let mut stmt = db.prepare(&format!(
        "{VISIBLE}
        SELECT v.id,v.title,k.chapter_id,k.id,substr(k.title,1,120),substr(k.explanation,1,420)
        FROM textbook_knowledge k JOIN visible v ON k.document_id=v.id
        WHERE instr(lower(k.title),lower(?5)) OR instr(lower(k.explanation),lower(?5))
        ORDER BY v.updated_at DESC,v.id,k.chapter_id,k.id LIMIT ?6 OFFSET ?7"
    ))?;
    let mut examples = db.prepare(
        "SELECT id,text FROM textbook_sentences WHERE document_id=?1
        AND chapter_id=?2 AND length(text) BETWEEN 3 AND 360 AND instr(lower(text),lower(?3))
        ORDER BY id LIMIT 3",
    )?;
    let mut rows = stmt.query(args)?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let doc: String = row.get(0)?;
        let chapter: String = row.get(2)?;
        let title: String = row.get(4)?;
        let needle = if title.trim().is_empty() {
            query
        } else {
            title.trim()
        };
        let hits = if needle.is_empty() {
            Vec::new()
        } else {
            examples
                .query_map(params![doc, chapter, needle], |r| {
                    Ok(json!({"ref":r.get::<_,String>(0)?,"quote":r.get::<_,String>(1)?}))
                })?
                .collect::<Result<Vec<_>, _>>()?
        };
        out.push(json!({"documentId":doc,"documentTitle":row.get::<_,String>(1)?,"chapterId":chapter,
            "ref":row.get::<_,String>(3)?,"title":title,"explanation":row.get::<_,String>(5)?,"examples":hits}));
    }
    Ok(out)
}
