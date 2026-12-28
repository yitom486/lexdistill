//! Build a lesson set from a saved, visible chapter. Queue entries and standalone
//! objective questions share a transaction and a single request identity.
mod content;

use super::{Catalog, Error, document, timestamp};
use crate::desktop::{
    cards::Language,
    evidence::hash,
    notebook::{Collection, Pool},
    objective::field,
};
use content::Lesson;
use rusqlite::{Connection, Transaction};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub(super) document_id: String,
    lesson_id: String,
    language: Language,
    count: u8,
    request_id: String,
}

impl Lesson {
    fn build(&self, lang: Language, limit: usize) -> Result<Vec<Value>, Error> {
        let prefix = if lang == Language::Ja {
            "jp"
        } else {
            lang.code()
        };
        let vocab = format!("{prefix}.vocab.review");
        let sentence = format!("{prefix}.sentence.review");
        let mut out = Vec::new();
        for e in &self.exercises {
            if out.len() == limit {
                break;
            }
            let answer = e["answer"].as_str().unwrap_or_default().trim();
            if answer.is_empty() {
                continue;
            }
            let content = field(e, "prompt")?;
            let mut q = json!({"prompt":content,"content":content,"correctAnswer":answer,
                "difficultyTier":2,"testedSkillId":vocab,"explanation":e["explanation"].as_str()
                .map(str::to_owned).unwrap_or_else(||format!("出自{}",self.title))});
            match field(e, "type")? {
                "CHOICE" => {
                    let choices: Vec<_> = e["options"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                        .map(str::trim)
                        .filter(|v| !v.is_empty())
                        .collect();
                    if !(2..=26).contains(&choices.len()) || !choices.contains(&answer) {
                        continue;
                    }
                    q["type"] = json!("MULTIPLE_CHOICE");
                    q["options"] = json!(choices);
                }
                "FILL_BLANK" => {
                    q["type"] = json!("FILL_IN_BLANK");
                    if let Some(v) = e.get("acceptableVariants") {
                        q["acceptableVariants"] = v.clone();
                    }
                }
                "TRANSLATION" | "SHORT_ANSWER" | "WRITING" => {
                    q["type"] = json!("TRANSLATION");
                    q["prompt"] = json!("翻译成中文");
                    q["testedSkillId"] = json!(sentence);
                }
                _ => continue,
            }
            out.push(q);
        }
        for (items, prompt, skill) in [
            (&self.words, "选出正确的中文意思", &vocab),
            (&self.lines, "选出正确的中文翻译", &sentence),
        ] {
            // Four distinct translations supply three alternatives even when the
            // current answer is among the first four. Keep the textbook order.
            let mut choices = Vec::new();
            for (_, meaning, _) in items {
                if !choices.contains(&meaning) {
                    choices.push(meaning);
                }
                if choices.len() == 4 {
                    break;
                }
            }
            if choices.len() < 3 {
                continue;
            }
            for (i, (content, answer, why)) in items.iter().enumerate() {
                if out.len() == limit {
                    break;
                }
                let mut options = vec![answer];
                options.extend(choices.iter().copied().filter(|v| *v != answer).take(3));
                let shift = i % options.len();
                options.rotate_left(shift);
                out.push(json!({"type":"MULTIPLE_CHOICE","prompt":prompt,"content":content,
                    "correctAnswer":answer,"options":options,"testedSkillId":skill,"difficultyTier":2,"explanation":why}));
            }
        }
        Ok(out)
    }
}

fn source(
    catalog: &Catalog,
    db: &Connection,
    user: &str,
    doc: &str,
    chapter: &str,
    count: u8,
) -> Result<(Lesson, Language), Error> {
    if !(1..=20).contains(&count)
        || chapter.trim().is_empty()
        || chapter.encode_utf16().count() > 256
    {
        return Err(Error::Invalid);
    }
    let mut stmt = super::shelf::visible(db, true)?;
    let mut rows = stmt.query([user, doc])?;
    let row = rows.next()?.ok_or(Error::NotFound)?;
    let language = match row.get::<_, String>(2)?.to_ascii_lowercase().as_str() {
        "en" => Language::En,
        "ja" => Language::Ja,
        "ko" => Language::Ko,
        _ => return Err(Error::Invalid),
    };
    let book = if let Some(raw) = row
        .get_ref(5)?
        .as_str_or_null()
        .map_err(|_| Error::Invalid)?
    {
        json!({"kind":"legacy","ast":super::reading::selected_ast(raw,chapter)?})
    } else {
        document(db, row, Some(chapter))?
            .ok_or(Error::Invalid)?
            .book
    };
    Ok((Lesson::read(catalog, &book, chapter, language)?, language))
}

pub(super) fn questions(
    catalog: &Catalog,
    db: &Connection,
    user: &str,
    doc: &str,
    chapter: &str,
    count: u8,
) -> Result<Value, Error> {
    let (lesson, language) = source(catalog, db, user, doc, chapter, count)?;
    let items = lesson.build(language, usize::from(count))?;
    Ok(
        json!({"documentId":doc,"chapterId":chapter,"bookTitle":lesson.book,
              "lessonTitle":lesson.title,"language":language.code(),"questions":items}),
    )
}

impl Request {
    pub(super) fn collect(
        &self,
        catalog: &Catalog,
        tx: &Transaction<'_>,
        user: &str,
        ms: i64,
    ) -> Result<Value, Error> {
        let Self {
            document_id: doc,
            lesson_id: chapter,
            request_id: request,
            language,
            count,
        } = self;
        catalog
            .evidence
            .validate("textbookRequestId", &json!(request))?;
        let (lesson, actual) = source(catalog, tx, user, doc, chapter, *count)?;
        if actual != *language {
            return Err(Error::Stale);
        }
        let mut questions = lesson.build(*language, usize::from(*count))?;
        if questions.is_empty() {
            return Err(Error::NotFound);
        }
        let collection = format!("pcol_lesson_{request}");
        let key = hash((user, doc, chapter, request, count))?;
        let source = format!("{doc}/{chapter}");
        let title = format!("《{}》{}专属测评", lesson.book, lesson.title);
        let category = format!("教材专属 · 《{}》{}", lesson.book, lesson.title);
        let now = timestamp(ms)?;
        for (index, q) in questions.iter_mut().enumerate() {
            q["id"] = json!(format!("q_txbook_{key}_{index}"));
        }
        let objective_ids = Collection {
            id: &collection,
            key: &key,
            title: &title,
            source: &source,
            language: *language,
            pool: Pool::Lesson(&category),
        }
        .store(tx, user, &questions, &now)?;
        Ok(
            json!({"documentId":doc,"lessonId":chapter,"language":language,"requestId":request,
          "collectionId":collection,"bookTitle":lesson.book,"lessonTitle":lesson.title,
          "questions":questions,"objectiveIds":objective_ids}),
        )
    }
}
