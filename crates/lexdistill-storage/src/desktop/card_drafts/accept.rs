use super::Draft;
use crate::desktop::{
    Error, Schedule, changed, collected_term::CollectedTerm, timestamp,
    vocabulary_card::VocabularyCard,
};
use lexdistill_core::fsrs::Card;
use rusqlite::{Transaction, params};

pub(super) fn save(tx: &Transaction<'_>, draft: &Draft, now_ms: i64) -> Result<String, Error> {
    if draft.headword.trim().is_empty()
        || draft.meanings.is_empty()
        || draft.meanings.iter().any(|v| v.trim().is_empty())
        || !matches!(draft.source.as_str(), "ai-enrich" | "agent" | "import")
    {
        return Err(Error::Invalid);
    }
    let now = timestamp(now_ms)?;
    let language = draft.language.code();
    let meaning = draft.meanings.join("；");
    let term = CollectedTerm {
        user: &draft.user_id,
        language,
        front: &draft.headword,
        reading: draft.reading.as_deref().unwrap_or_default(),
        meaning: &meaning,
    };
    let tags = vec!["草稿接受".into(), draft.source.clone()];
    let id = if draft.kind == "word" && draft.card_type == "VOCABULARY" {
        let vocab = term.vocabulary(tx, &now)?;
        let saved = VocabularyCard {
            user: term.user,
            language,
            vocab: &vocab,
            entry: None,
            front: term.front,
            reading: term.reading,
            meaning: &meaning,
            pos: draft.part_of_speech.as_deref(),
            examples: vec![],
            tags,
        }
        .save(tx, now_ms)?;
        changed(tx.execute(
            "UPDATE flashcards SET studied_at=coalesce(studied_at,?1)
             WHERE id=?2 AND user_id=?3 AND language=?4",
            params![now, saved.card.id, term.user, language],
        )?)?;
        saved.card.id
    } else {
        let schedule = Schedule::from_card(Card::new(now_ms))?;
        tx.query_row(
            "INSERT INTO flashcards(id,user_id,language,type,front,back,phonetic,part_of_speech,tags,fsrs,studied_at)
             VALUES('card_draft_'||lower(hex(randomblob(16))),?1,?2,?3,?4,?5,?6,?7,?8,?9,?10) RETURNING id",
            params![term.user,language,draft.card_type,term.front,meaning,draft.reading,draft.part_of_speech,
                serde_json::json!(tags).to_string(),serde_json::to_string(&schedule).map_err(|_|Error::Invalid)?,now],
            |row|row.get(0),
        )?
    };
    if draft.kind == "word" {
        let source = if draft.source == "import" {
            "import"
        } else {
            "collect"
        };
        term.record(tx, &id, &format!("tocc_draft_{}", draft.id), &now, source)?;
    }
    Ok(id)
}
