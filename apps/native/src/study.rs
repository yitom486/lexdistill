//! Native adapter to the same profile, queue and FSRS transaction used by Tauri.
use lexdistill_core::fsrs::Rating;
use lexdistill_runtime::{OWNER, review};
use lexdistill_storage::desktop::{
    Review,
    cards::{Language, PageRequest},
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::path::Path;

// The runtime returns opaque Serialize records. Decode only the fields the
// native view actually needs. A missing field must fail the read, not become 0.
pub fn project<T: DeserializeOwned>(record: impl Serialize) -> Result<T, String> {
    serde_json::to_value(record)
        .and_then(serde_json::from_value)
        .map_err(|err| format!("本地学习数据不完整，请核对应用版本。{err}"))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub id: String,
    user_id: String,
    language: Language,
    pub front: String,
    pub back: String,
    pub phonetic: Option<String>,
    pub part_of_speech: Option<String>,
    pub examples: Vec<Example>,
    pub fsrs: Schedule,
}

#[derive(Deserialize)]
pub struct Example {
    pub text: String,
    pub translation: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Schedule {
    pub due_at: String,
    pub reps: u32,
}

pub struct Queue {
    pub current: Option<Card>,
    pub total: u32,
    pub due: u32,
    pub next: Option<i64>,
}

pub fn queue(path: &Path, language: Language) -> Result<Queue, String> {
    let page = review::review_page(
        path,
        PageRequest {
            language,
            due_only: true,
            limit: 1,
            offset: 0,
        },
    )?;
    let current = page
        .cards
        .into_iter()
        .next()
        .map(project::<Card>)
        .transpose()?;
    if current.is_some() != (page.due_count > 0)
        || current
            .as_ref()
            .is_some_and(|c| c.user_id != OWNER || c.language != language)
    {
        return Err("卡片与当前学习档案不匹配，请刷新。".into());
    }
    Ok(Queue {
        current,
        total: page.total,
        due: page.due_count,
        next: page.next_due_at_ms,
    })
}

impl Card {
    pub fn rating_for(&self, language: Language, rating: Rating) -> Result<Review, String> {
        if language != self.language || self.user_id != OWNER {
            return Err("请在卡片所属的学习档案中评分。".into());
        }
        Ok(Review {
            user_id: OWNER.into(),
            card_id: self.id.clone(),
            rating,
            expected_due_at: self.fsrs.due_at.clone(),
            expected_reps: self.fsrs.reps,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rating_once_and_only_in_the_visible_track() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("lexdistill.db");
        let mut en = queue(&db, Language::En).unwrap();
        let ja = queue(&db, Language::Ja).unwrap();
        let card = en.current.take().unwrap();
        assert!(card.rating_for(Language::Ja, Rating::Good).is_err());
        let grade = || card.rating_for(Language::En, Rating::Good).unwrap();
        review::review_grade(&db, grade()).unwrap();
        assert!(review::review_grade(&db, grade()).is_err());
        assert_eq!(queue(&db, Language::En).unwrap().due + 1, en.due);
        assert_eq!(queue(&db, Language::Ja).unwrap().due, ja.due);
    }
}
