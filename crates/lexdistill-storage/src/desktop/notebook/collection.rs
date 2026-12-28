//! A generated set, its ordered practice items and their question-pool copies
//! either all commit or all roll back. Replays compare the original rows.
use super::{Error, Language, Question, changed};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

pub(in crate::desktop) enum Pool<'a> {
    Lesson(&'a str),
    Content(&'a str),
}
pub(in crate::desktop) struct Collection<'a> {
    pub id: &'a str,
    pub key: &'a str,
    pub title: &'a str,
    pub source: &'a str,
    pub language: Language,
    pub pool: Pool<'a>,
}
impl Collection<'_> {
    pub(in crate::desktop) fn store(
        &self,
        tx: &Connection,
        user: &str,
        questions: &[Value],
        now: &str,
    ) -> Result<Vec<String>, Error> {
        let Self {
            id: collection,
            title,
            source,
            language,
            key,
            ..
        } = self;
        let lang = language.code();
        let existing = tx
            .query_row(
                "SELECT user_id=? AND language=? AND source_ref=? AND title=?
            AND intent='GENERATE_QUIZ' AND plan_run_id IS NULL AND
            (SELECT count(*) FROM practice_items WHERE collection_id=c.id)=?
            FROM practice_collections c WHERE id=?",
                params![
                    user,
                    lang,
                    source,
                    title,
                    questions.len() as i64,
                    collection
                ],
                |r| r.get::<_, bool>(0),
            )
            .optional()?;
        if existing == Some(false) {
            return Err(Error::Stale);
        }
        let replay = existing.is_some();
        if !replay {
            changed(tx.execute("INSERT INTO practice_collections(id,user_id,language,title,intent,source_ref,created_at)
                VALUES (?,?,?,?,'GENERATE_QUIZ',?,?)",params![collection,user,lang,title,source,now])?)?;
        }
        let mut saved_ids = Vec::new();
        for (index, q) in questions.iter().enumerate() {
            let item = format!("pitem_{key}_{index}");
            let skills = json!([q["testedSkillId"]]).to_string();
            if replay {
                let args = params![
                    item,
                    user,
                    lang,
                    collection,
                    q.to_string(),
                    skills,
                    source,
                    index as i64
                ];
                if !tx.prepare_cached("SELECT 1 FROM practice_items WHERE id=? AND user_id=? AND language=?
                    AND collection_id=? AND question_json=? AND skill_ids=? AND source_ref=? AND sort_order=?")?.exists(args)? {
                    return Err(Error::Stale);
                }
            } else {
                changed(tx.execute("INSERT INTO practice_items(id,user_id,language,collection_id,question_json,
                   skill_ids,source_ref,sort_order,collected_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                   params![item,user,lang,collection,q.to_string(),skills,source,index as i64,now])?)?;
            }
            let question = match self.pool {
                Pool::Lesson(_) if q["type"] == "TRANSLATION" => continue,
                Pool::Lesson(category) => Question::from_lesson(q, category)?,
                Pool::Content(category) => Question::from_content(q, category)?,
            };
            question.save_generated(tx, user, *language, now, replay)?;
            saved_ids.push(q["id"].as_str().ok_or(Error::Invalid)?.to_owned());
        }
        Ok(saved_ids)
    }
}
