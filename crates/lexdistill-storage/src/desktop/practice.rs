//! Only explicitly selected items from the requested practice collection become cards.
use super::{
    Error,
    batch::{Content, initial_schedule},
    cards::Language,
    catalog::{Catalog, PrepareError},
    collected_term::limited,
    vocabulary_card::trimmed,
};
use rusqlite::{Connection, Row, params};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Collections {
    user_id: String,
    language: Language,
    collections: Vec<Collection>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Collection {
    id: String,
    title: String,
    intent: String,
    created_at: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Items {
    user_id: String,
    language: Language,
    collection_id: String,
    items: Vec<Item>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    id: String,
    collection_id: String,
    question: Question,
    skill_ids: Vec<String>,
    sort_order: u32,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Question {
    prompt: String,
    content: String,
    correct_answer: String,
    explanation: String,
    tested_skill_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conversion {
    user_id: String,
    language: Language,
    collection_id: String,
    item_ids: Vec<String>,
    created_count: usize,
    card_ids: Vec<String>,
    skipped_item_ids: Vec<String>,
}

fn check_collection(
    db: &Connection,
    user: &str,
    language: Language,
    id: &str,
) -> Result<(), Error> {
    if trimmed(id).is_empty()
        || !db
            .prepare(
                "SELECT 1 FROM practice_collections WHERE user_id=?1 AND language=?2 AND id=?3",
            )?
            .exists(params![user, language.code(), id])?
    {
        return Err(Error::NotFound);
    }
    Ok(())
}

const ITEMS: &str = "SELECT id,collection_id,question_json,skill_ids,sort_order FROM practice_items
    WHERE user_id=?1 AND language=?2 AND collection_id=?3";

impl Item {
    fn read(row: &Row<'_>) -> Result<Self, Error> {
        let question: Question =
            serde_json::from_str(&row.get::<_, String>(2)?).map_err(|_| Error::Invalid)?;
        let skill_ids = match row.get::<_, Option<String>>(3)? {
            Some(s) if !s.is_empty() => serde_json::from_str(&s).map_err(|_| Error::Invalid)?,
            _ => Vec::new(),
        };
        if trimmed(&question.content).is_empty() && trimmed(&question.prompt).is_empty() {
            return Err(Error::Invalid);
        }
        Ok(Self {
            id: row.get(0)?,
            collection_id: row.get(1)?,
            question,
            skill_ids,
            sort_order: row.get(4)?,
        })
    }

    fn card(self, id: String) -> Content {
        let q = self.question;
        let front = if trimmed(&q.content).is_empty() {
            trimmed(&q.prompt)
        } else {
            trimmed(&q.content)
        };
        let mut parts = Vec::new();
        if !q.correct_answer.is_empty() {
            parts.push(format!("答案：{}", q.correct_answer));
        }
        if !trimmed(&q.explanation).is_empty() {
            parts.push(trimmed(&q.explanation).to_owned());
        }
        let back = if parts.is_empty() {
            q.prompt.as_str().to_owned()
        } else {
            parts.join("\n")
        };
        let mut tags = vec!["练习队列".into()];
        if self.skill_ids.is_empty() {
            tags.push(if q.tested_skill_id.is_empty() {
                "review".into()
            } else {
                q.tested_skill_id
            });
        } else {
            tags.extend(self.skill_ids.into_iter().take(3).filter(|s| !s.is_empty()));
        }
        Content::vocabulary(id, limited(front, 240), limited(&back, 800), tags)
    }
}

impl Catalog {
    pub fn practice_collections(
        &self,
        path: &Path,
        user: &str,
        language: Language,
    ) -> Result<Collections, PrepareError> {
        let db = self.checked_reader(path)?;
        let mut stmt = db.prepare(
            "SELECT id,title,intent,created_at FROM practice_collections
            WHERE user_id=?1 AND language=?2 ORDER BY created_at DESC,rowid DESC LIMIT 20",
        )?;
        let collections = stmt
            .query_map(params![user, language.code()], |r| {
                Ok(Collection {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    intent: r.get(2)?,
                    created_at: r.get(3)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(Collections {
            user_id: user.into(),
            language,
            collections,
        })
    }

    pub fn practice_items(
        &self,
        path: &Path,
        user: &str,
        language: Language,
        id: &str,
    ) -> Result<Items, PrepareError> {
        let mut db = self.checked_reader(path)?;
        let tx = db.transaction()?;
        check_collection(&tx, user, language, id)?;
        let mut stmt = tx.prepare(&format!("{ITEMS} ORDER BY sort_order,rowid"))?;
        let mut rows = stmt.query(params![user, language.code(), id])?;
        let mut items = Vec::new();
        while let Some(row) = rows.next()? {
            items.push(Item::read(row)?);
        }
        Ok(Items {
            user_id: user.into(),
            language,
            collection_id: id.into(),
            items,
        })
    }

    pub fn practice_to_cards(
        &self,
        path: &Path,
        user: &str,
        language: Language,
        id: &str,
        ids: Vec<String>,
        now_ms: i64,
    ) -> Result<Conversion, PrepareError> {
        let mut item_ids = Vec::new();
        for raw in ids {
            let key = trimmed(&raw);
            if !key.is_empty() && !item_ids.iter().any(|existing| existing == key) {
                item_ids.push(key.to_owned());
                if item_ids.len() > 50 {
                    return Err(Error::Invalid.into());
                }
            }
        }
        if item_ids.is_empty() {
            return Err(Error::Invalid.into());
        }
        let schedule = initial_schedule(now_ms)?;
        self.checked_write(path, user, |tx| {
            check_collection(tx, user, language, id)?;
            let mut find = tx.prepare(&format!("{ITEMS} AND id=?4"))?;
            let mut existing =
                tx.prepare("SELECT user_id,language,type FROM flashcards WHERE id=?1")?;
            let mut card_ids = Vec::new();
            let mut skipped_item_ids = Vec::new();
            for key in &item_ids {
                let mut rows = find.query(params![user, language.code(), id, key])?;
                let Some(row) = rows.next()? else {
                    skipped_item_ids.push(key.clone());
                    continue;
                };
                // practice_items.id is globally unique. A retry must never rewrite a learner's edits.
                let card_id = format!("card_pq_{key}");
                if let Some(card) = existing.query([&card_id])?.next()? {
                    if card.get::<_, String>(0)? != user
                        || card.get::<_, String>(1)? != language.code()
                        || card.get::<_, String>(2)? != "VOCABULARY"
                    {
                        return Err(Error::Stale);
                    }
                    skipped_item_ids.push(key.clone());
                    continue;
                }
                Item::read(row)?.card(card_id.clone()).save(
                    tx,
                    user,
                    language.code(),
                    &schedule,
                )?;
                card_ids.push(card_id);
            }
            Ok(Conversion {
                user_id: user.into(),
                language,
                collection_id: id.into(),
                item_ids,
                created_count: card_ids.len(),
                card_ids,
                skipped_item_ids,
            })
        })
    }
}
