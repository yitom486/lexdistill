//! Shared vocabulary identity and encounter accounting for dictionary and draft collections.
use super::{Error, changed, vocabulary_card::trimmed};
use rusqlite::{Connection, params};

pub(super) struct CollectedTerm<'a> {
    pub user: &'a str,
    pub language: &'a str,
    pub front: &'a str,
    pub reading: &'a str,
    pub meaning: &'a str,
}

// JavaScript limits text in UTF-16 code units. Keep supplementary characters intact.
pub(super) fn limited(value: &str, max: usize) -> String {
    let mut n = 0;
    value
        .chars()
        .take_while(|c| {
            n += c.len_utf16();
            n <= max
        })
        .collect()
}

impl CollectedTerm<'_> {
    pub(super) fn vocabulary(&self, db: &Connection, now: &str) -> Result<String, Error> {
        self.vocabulary_with_level(db, now, None)
    }

    pub(super) fn vocabulary_with_level(
        &self,
        db: &Connection,
        now: &str,
        level: Option<&str>,
    ) -> Result<String, Error> {
        db.execute(
            "INSERT INTO global_vocabulary(id,user_id,language,word,reading,meaning,created_at,jlpt_level,level_source)
            VALUES('vocabulary_'||lower(hex(randomblob(16))),?1,?2,?3,?4,?5,?6,?7,CASE WHEN ?7 IS NOT NULL THEN 'MODEL_ESTIMATE' END)
            ON CONFLICT(user_id,language,word,reading) DO NOTHING",
            params![
                self.user,
                self.language,
                self.front,
                self.reading,
                self.meaning,
                now,
                level
            ],
        )?;
        Ok(db.query_row(
            "SELECT id FROM global_vocabulary
             WHERE user_id=?1 AND language=?2 AND word=?3 AND reading=?4",
            params![self.user, self.language, self.front, self.reading],
            |r| r.get(0),
        )?)
    }

    pub(super) fn record(
        &self,
        db: &Connection,
        card: &str,
        action: &str,
        now: &str,
        source: &str,
    ) -> Result<(), Error> {
        let word = limited(self.front, 64);
        let reading = limited(self.reading, 64);
        let key = format!("{}\u{1}{}", trimmed(&word), trimmed(&reading));
        let written = db.execute(
            "INSERT INTO term_occurrences(id,user_id,language,term_key,source,created_at)
            VALUES(?1,?2,?3,?4,?6,?5) ON CONFLICT(id) DO NOTHING",
            params![action, self.user, self.language, key, now, source],
        )?;
        if written == 0 {
            let replay = db.prepare(
                "SELECT 1 FROM term_occurrences o
                 JOIN encountered_terms t USING(user_id,language,term_key)
                WHERE o.id=?1 AND o.source=?6 AND o.user_id=?2 AND o.language=?3 AND o.term_key=?4 AND t.flashcard_id=?5",
            )?
                .exists(params![action,self.user,self.language,key,card,source])?;
            return if replay { Ok(()) } else { Err(Error::Stale) };
        }
        changed(db.execute(
            "INSERT INTO encountered_terms(user_id,language,term_key,headword,reading,status,
                exposure_count,lookup_count,read_count,first_seen_at,last_seen_at,flashcard_id)
            VALUES(?1,?2,?3,?4,NULLIF(?5,''),'collected',1,0,?8,?6,?6,?7)
            ON CONFLICT(user_id,language,term_key) DO UPDATE SET exposure_count=exposure_count+1,
                read_count=read_count+excluded.read_count,last_seen_at=excluded.last_seen_at,flashcard_id=excluded.flashcard_id,
                status=CASE WHEN status IN ('reviewing','mastered') THEN status ELSE 'collected' END",
            params![self.user,self.language,key,word,reading,now,card,source=="import"],
        )?)
    }
}
