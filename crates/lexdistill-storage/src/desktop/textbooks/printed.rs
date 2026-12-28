//! An unconfirmed fill-in key cannot release an answer. The reference and exercise
//! are checked again in the same immediate transaction that writes the first key.
use super::*;
use crate::desktop::{cards::Language, changed, evidence::hash};
use std::collections::HashSet;
use unicode_normalization::UnicodeNormalization;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Printed {
    document_id: String,
    chapter_id: String,
    exercise_id: String,
    action: Action,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Action {
    Read,
    Confirm {
        basis: String,
        key: Value,
        lesson: String,
        group: String,
        first: u64,
        count: usize,
    },
}

struct Context {
    chapter_title: String,
    prompt: String,
    count: usize,
    fingerprint: String,
    chapters: Value,
    basis: String,
}

fn label(raw: &str) -> String {
    raw.nfkc()
        .flat_map(char::to_uppercase)
        .collect::<String>()
        .replace('課', "课")
        .replace("練習", "练习")
        .replace(['—', '–', '−'], "-")
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '\u{feff}')
        .collect()
}

fn valid_slot(slot: &Value, number: Option<u64>) -> bool {
    let Some(answers) = slot["answers"].as_array() else {
        return false;
    };
    let mut distinct = HashSet::new();
    number.is_some()
        && slot["number"].as_u64() == number
        && !answers.is_empty()
        && answers.iter().all(|a| {
            a.as_str()
                .is_some_and(|s| !s.trim().is_empty() && s.trim() == s && distinct.insert(s))
        })
}

impl Printed {
    fn current(&self, catalog: &Catalog, db: &Connection, user: &str) -> Result<Context, Error> {
        let doc = &self.document_id;
        let chapter = &self.chapter_id;
        let id = &self.exercise_id;
        let (language, fingerprint, raw) = db
            .query_row(
                "SELECT language,source_fingerprint,chapters_json FROM documents
              WHERE id=? AND user_id=?",
                [doc.as_str(), user],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, Option<String>>(2)?,
                    ))
                },
            )
            .optional()?
            .ok_or(Error::NotFound)?;
        let fingerprint = fingerprint
            .filter(|s| inspection::valid_hash(s))
            .ok_or(Error::Stale)?;
        let chapters = catalog
            .evidence
            .parse("chapterManifest", raw.ok_or(Error::NotFound)?)?;
        let (title, exercise) =
            submission::current_exercise(db, user, Language::parse(&language)?, doc, chapter, id)?;
        if exercise.get("printedKey") != Some(&Value::Null) {
            return Err(Error::Stale);
        }
        catalog.evidence.validate("textbookSnapshot",&json!({"documentId":doc,"chapterId":chapter,"chapterTitle":title,
          "language":language,"exercise":exercise,"knowledge":[],"rubricVersion":"textbook-grade-v1"}))?;
        let count = exercise["answer"].as_array().map_or(1, Vec::len);
        if !(1..=100).contains(&count) {
            return Err(Error::Invalid);
        }
        let basis = hash((
            user,
            doc,
            chapter,
            &language,
            &title,
            &fingerprint,
            &exercise,
        ))?;
        let prompt = exercise["prompt"]
            .as_str()
            .ok_or(Error::Invalid)?
            .to_owned();
        Ok(Context {
            chapter_title: title,
            prompt,
            count,
            fingerprint,
            chapters,
            basis,
        })
    }

    fn apply(&self, catalog: &Catalog, db: &Connection, user: &str) -> Result<Value, Error> {
        let current = self.current(catalog, db, user)?;
        let result = match &self.action {
            Action::Read => {
                json!({"kind":"read","chapterTitle":current.chapter_title,"prompt":current.prompt,
                "answerCount":current.count,"fingerprint":current.fingerprint,"chapters":current.chapters,"basis":current.basis})
            }
            Action::Confirm {
                basis,
                key,
                lesson,
                group,
                first,
                count,
            } => {
                catalog.evidence.validate("printedKey", key)?;
                let slots = key["slots"].as_array().ok_or(Error::Invalid)?;
                let page = key["page"].as_u64().ok_or(Error::Invalid)?;
                if *basis != current.basis
                    || key["fingerprint"] != current.fingerprint
                    || slots.len() != current.count
                    || slots.len() != *count
                    || *first == 0
                    || page == 0
                    || key
                        .get("endPage")
                        .is_some_and(|end| end.as_u64() != page.checked_add(1))
                    || label(key["lesson"].as_str().ok_or(Error::Invalid)?) != label(lesson)
                    || label(key["group"].as_str().ok_or(Error::Invalid)?) != label(group)
                    || !slots
                        .iter()
                        .enumerate()
                        .all(|(i, slot)| valid_slot(slot, first.checked_add(i as u64)))
                {
                    return Err(Error::Stale);
                }
                changed(db.execute(
                    "UPDATE textbook_exercise_items SET printed_key_json=?
                   WHERE id=? AND document_id=? AND chapter_id=? AND printed_key_json IS NULL",
                    params![
                        key.to_string(),
                        self.exercise_id,
                        self.document_id,
                        self.chapter_id
                    ],
                )?)?;
                json!({"kind":"confirm","basis":basis,"key":key})
            }
        };
        Ok(
            json!({"operation":"studyPrinted","userId":user,"documentId":self.document_id,"chapterId":self.chapter_id,
          "exerciseId":self.exercise_id,"result":result}),
        )
    }
}

impl Catalog {
    pub(in crate::desktop) fn printed(
        &self,
        path: &Path,
        user: &str,
        query: Printed,
        _ms: i64,
    ) -> Result<Value, PrepareError> {
        if matches!(query.action, Action::Read) {
            let mut db = self.checked_reader(path)?;
            let tx = db.transaction()?;
            Ok(query.apply(self, &tx, user)?)
        } else {
            self.checked_write(path, user, |tx| query.apply(self, tx, user))
        }
    }
}
