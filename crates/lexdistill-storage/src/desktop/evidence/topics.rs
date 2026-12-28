//! Classify each attempt before grouping. A multiple choice item attached to
//! a reading passage belongs to reading even if it shares a standalone skill.
use super::*;

pub(in crate::desktop) fn topic(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "FILL" | "FILL_IN_BLANK" | "FILL_BLANK" => "FILL_BLANK",
        "CHOICE" | "MULTIPLE_CHOICE" => "CHOICE",
        "SENTENCE_REORDER" | "REORDER" => "REORDER",
        "DICTATION" | "LISTENING_DICTATION" => "DICTATION",
        "READING" => "READING",
        "LISTENING" => "LISTENING",
        "TRANSLATION" => "TRANSLATION",
        "WRITING" => "WRITING",
        "VOCABULARY" => "VOCABULARY",
        "GRAMMAR" => "GRAMMAR",
        "SPEAKING" => "SPEAKING",
        _ => return None,
    })
}

impl Resources {
    pub(in crate::desktop) fn topic_groups(
        &self,
        db: &Connection,
        user: &str,
        lang: Language,
    ) -> Result<Value, Error> {
        let mut entries = Vec::new();
        self.assessment(db, user, lang, &mut entries)?;
        self.reading(db, user, lang, &mut entries)?;
        self.writing(db, user, lang, &mut entries)?;
        self.exam_entries(db, user, lang, &mut entries)?;
        records::quizzes(db, user, lang, &mut entries)?;
        let mut buckets: HashMap<&str, Vec<Entry>> = HashMap::new();
        for e in entries {
            let key = match e.source {
                "reading" | "review" => Some("READING"),
                "writing" => Some("WRITING"),
                _ => e.topic,
            };
            if let Some(key) = key {
                buckets.entry(key).or_default().push(e);
            }
        }
        let mut result = json!({});
        for (topic, items) in buckets {
            result[topic] = json!(groups::summarize(&items, self.minimum)?);
        }
        Ok(result)
    }
}
