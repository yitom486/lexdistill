//! The collection grid never needs the textbook sources or AI explanations.
//! Count and slice the same learner's rows in a single read transaction.
use super::{CARD_LINK, Catalog, Error, Language, Path, PrepareError};
use rusqlite::params;

#[derive(Clone, Copy)]
pub struct Request {
    pub index: usize,
    pub limit: usize,
    pub collected: Option<bool>,
}

pub struct Counts {
    pub total: usize,
    pub collected: usize,
    pub matching: usize,
    pub index: usize,
}

pub struct Page {
    pub counts: Counts,
    pub entries: Vec<Word>,
}

pub struct Word {
    pub id: String,
    pub word: String,
    pub reading: String,
    pub meaning: String,
    pub collected: bool,
}

impl Catalog {
    pub fn vocabulary_page(
        &self,
        path: &Path,
        user: &str,
        language: Language,
        request: Request,
    ) -> Result<Page, PrepareError> {
        if user.trim().is_empty() || !(1..=500).contains(&request.limit) {
            return Err(Error::Invalid.into());
        }
        let mut db = self.checked_reader(path)?;
        let tx = db.transaction()?;
        // Count on the identity index. Start the second count from linked
        // cards rather than fetching the large learning_json of every word.
        let scope = [user, language.code()];
        let total: usize = tx.query_row(
            "SELECT count(*) FROM global_vocabulary WHERE user_id=?1 AND language=?2",
            scope,
            |row| row.get::<_, u32>(0).map(|n| n as usize),
        )?;
        let collected: usize = tx.query_row(
            &format!(
                "SELECT count(c.id) FROM flashcards c JOIN global_vocabulary v ON {CARD_LINK}
                WHERE c.user_id=?1 AND c.language=?2 AND c.vocabulary_id IS NOT NULL"
            ),
            scope,
            |row| row.get::<_, u32>(0).map(|n| n as usize),
        )?;
        let pending = total.checked_sub(collected).ok_or(Error::Invalid)?;
        let matching = match request.collected {
            Some(true) => collected,
            Some(false) => pending,
            None => total,
        };
        // Adding the only remaining word on the final page can remove that page.
        let index = request
            .index
            .min(matching.saturating_sub(1) / request.limit);
        let mut entries = Vec::with_capacity(request.limit.min(matching));
        if matching != 0 {
            let mut statement = tx.prepare(&format!(
                "SELECT v.id,v.word,v.reading,v.meaning,c.id IS NOT NULL
                 FROM global_vocabulary v LEFT JOIN flashcards c ON {CARD_LINK}
                 WHERE v.user_id=?1 AND v.language=?2
                   AND (?3 IS NULL OR (c.id IS NOT NULL)=?3)
                 ORDER BY v.word,v.reading LIMIT ?4 OFFSET ?5"
            ))?;
            let mut rows = statement.query(params![
                user,
                language.code(),
                request.collected,
                request.limit as u32,
                (index * request.limit) as u32,
            ])?;
            while let Some(row) = rows.next()? {
                entries.push(Word {
                    id: row.get(0)?,
                    word: row.get(1)?,
                    reading: row.get(2)?,
                    meaning: row.get(3)?,
                    collected: row.get(4)?,
                });
            }
        }
        tx.commit()?;
        Ok(Page {
            counts: Counts {
                total,
                collected,
                matching,
                index,
            },
            entries,
        })
    }
}
