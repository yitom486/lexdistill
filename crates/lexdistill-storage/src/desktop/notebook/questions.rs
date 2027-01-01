use super::*;
use rusqlite::{OptionalExtension, Row};
use std::collections::HashSet;

#[derive(Deserialize)]
pub(crate) struct Gate {
    pub(in crate::desktop) cap: i64,
    pub(in crate::desktop) blocked: HashSet<String>,
}

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Reading {
    set_id: String,
    title: String,
    body: String,
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum Choice {
    Text(String),
    Item {
        key: String,
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        note: Option<String>,
    },
}
impl Choice {
    fn label(&self) -> &str {
        match self {
            Self::Text(s) | Self::Item { text: s, .. } => s,
        }
    }
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Question {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    category: String,
    prompt: String,
    content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    options: Option<Vec<Choice>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    chunks: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reading: Option<Reading>,
    correct_answer: String,
    explanation: String,
    tested_skill: String,
    #[serde(skip_serializing)]
    difficulty_tier: Option<u8>,
    #[serde(skip_serializing)]
    acceptable_variants: Option<Vec<String>>,
    #[serde(skip)]
    dictation: Option<serde_json::Value>,
}
pub(super) fn language(skill: &str) -> Language {
    if skill.starts_with("en.") {
        Language::En
    } else if skill.starts_with("ko.") {
        Language::Ko
    } else {
        Language::Ja
    }
}
pub(super) fn ui_type(kind: &str) -> Option<&'static str> {
    match kind {
        "MULTIPLE_CHOICE" | "CHOICE" => Some("MULTIPLE_CHOICE"),
        "FILL_IN_BLANK" | "FILL_BLANK" => Some("FILL_IN_BLANK"),
        "SENTENCE_REORDER" | "REORDER" => Some("SENTENCE_REORDER"),
        _ => None,
    }
}
pub(super) fn parse<T: serde::de::DeserializeOwned>(
    raw: Option<String>,
) -> Result<Option<T>, Error> {
    raw.filter(|v| !v.is_empty())
        .map(|v| serde_json::from_str(&v).map_err(|_| Error::Invalid))
        .transpose()
}
fn encode<T: Serialize>(value: Option<&T>) -> Result<Option<String>, Error> {
    value
        .map(|v| serde_json::to_string(v).map_err(|_| Error::Invalid))
        .transpose()
}
impl Question {
    /// Local drill metadata. Difficulty stays out of serialized question reports.
    pub fn drill_key(&self) -> (&str, &str, Option<u8>) {
        (&self.id, &self.tested_skill, self.difficulty_tier)
    }

    fn read(row: &Row<'_>) -> Result<Self, Error> {
        #[derive(Deserialize)]
        struct Extras {
            reading: Option<Reading>,
        }
        let reading = parse::<Extras>(row.get("extras_json")?)
            .ok()
            .flatten()
            .and_then(|v| v.reading);
        Ok(Self {
            id: row.get("id")?,
            kind: row.get("type")?,
            category: row.get("category")?,
            prompt: row.get("prompt")?,
            content: row.get("content")?,
            options: parse(row.get("options")?)?,
            chunks: parse(row.get("chunks")?)?,
            reading,
            correct_answer: row.get("correct_answer")?,
            explanation: row.get("explanation")?,
            tested_skill: row.get("tested_skill_id")?,
            difficulty_tier: None,
            acceptable_variants: None,
            dictation: None,
        })
    }
    fn validate(&self, lang: Language) -> Result<(), Error> {
        if [&self.id, &self.tested_skill, &self.correct_answer]
            .iter()
            .any(|s| s.trim().is_empty())
            || language(&self.tested_skill) != lang
            || self.difficulty_tier.is_some_and(|n| !(1..=5).contains(&n))
            || ui_type(&self.kind).is_none()
            || (self.content.trim().is_empty() && self.prompt.trim().is_empty())
            || (ui_type(&self.kind) == Some("MULTIPLE_CHOICE")
                && self
                    .options
                    .as_ref()
                    .is_none_or(|v| v.len() < 2 || v.iter().any(|o| o.label().trim().is_empty())))
        {
            return Err(Error::Invalid);
        }
        Ok(())
    }
    pub(in crate::desktop) fn from_lesson(
        item: &serde_json::Value,
        category: &str,
    ) -> Result<Self, Error> {
        let mut q = Self::from_content(item, category)?;
        q.kind = ui_type(&q.kind).ok_or(Error::Invalid)?.into();
        Ok(q)
    }

    pub(in crate::desktop) fn from_content(
        item: &serde_json::Value,
        category: &str,
    ) -> Result<Self, Error> {
        let mut value = item.clone();
        let fields = value.as_object_mut().ok_or(Error::Invalid)?;
        let skill = fields.shift_remove("testedSkillId").ok_or(Error::Invalid)?;
        fields.insert("testedSkill".into(), skill);
        fields.insert("category".into(), serde_json::json!(category));
        let dictation = fields.shift_remove("dictation");
        let mut q: Question = serde_json::from_value(value).map_err(|_| Error::Invalid)?;
        q.dictation = dictation;
        Ok(q)
    }

    pub(in crate::desktop) fn save_generated(
        &self,
        tx: &Connection,
        user: &str,
        lang: Language,
        now: &str,
        replay: bool,
    ) -> Result<(), Error> {
        if matches!(self.kind.as_str(), "TRANSLATION" | "LISTENING_DICTATION") {
            if language(&self.tested_skill) != lang
                || self.correct_answer.trim().is_empty()
                || self.prompt.trim().is_empty()
                || (self.kind == "LISTENING_DICTATION"
                    && self
                        .dictation
                        .as_ref()
                        .and_then(|d| d["fullJapanese"].as_str())
                        .is_none_or(|s| s.trim().is_empty()))
            {
                return Err(Error::Invalid);
            }
        } else {
            self.validate(lang)?;
        }
        if !replay {
            return self.insert(tx, user, lang, now);
        }
        let mut stmt = tx.prepare_cached(
            "SELECT * FROM quiz_questions WHERE id=? AND user_id=? AND language=?",
        )?;
        let mut rows = stmt.query(params![self.id, user, lang.code()])?;
        let row = rows.next()?.ok_or(Error::Stale)?;
        let stored = Self::read(row)?;
        if !stored.matches(self)
            || stored.kind != self.kind
            || row.get::<_, Option<String>>("options")? != encode(self.options.as_ref())?
            || stored.chunks != self.chunks
            || stored.explanation != self.explanation
            || stored.category != self.category
            || row.get::<_, u8>("difficulty")? != self.difficulty_tier.unwrap_or(3)
            || row.get::<_, Option<String>>("extras_json")? != self.extras()?
        {
            return Err(Error::Stale);
        }
        Ok(())
    }

    fn extras(&self) -> Result<Option<String>, Error> {
        let mut extras = serde_json::Map::new();
        if let Some(dictation) = &self.dictation {
            extras.insert("dictation".into(), dictation.clone());
        }
        if let Some(reading) = &self.reading {
            extras.insert("reading".into(), serde_json::json!(reading));
        }
        if let Some(variants) = &self.acceptable_variants {
            extras.insert("acceptableVariants".into(), serde_json::json!(variants));
        }
        encode((!extras.is_empty()).then_some(&extras))
    }

    fn insert(
        &self,
        tx: &Connection,
        user: &str,
        lang: Language,
        created: &str,
    ) -> Result<(), Error> {
        changed(tx.execute(
                        "INSERT INTO quiz_questions(id,user_id,language,type,category,prompt,content,options,chunks,
                         correct_answer,explanation,tested_skill_id,extras_json,created_at,difficulty)
                         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)",
                        params![self.id,user,lang.code(),self.kind,self.category,self.prompt,self.content,
                            encode(self.options.as_ref())?,encode(self.chunks.as_ref())?,self.correct_answer,
                            self.explanation,self.tested_skill,self.extras()?,
                            created,self.difficulty_tier.unwrap_or(3)],
                    )?)
    }

    fn matches(&self, q: &Question) -> bool {
        ui_type(&self.kind) == ui_type(&q.kind)
            && self.tested_skill == q.tested_skill
            && self.prompt == q.prompt
            && self.content == q.content
            && self.correct_answer == q.correct_answer
            && self.options.iter().flatten().map(Choice::label).eq(q
                .options
                .iter()
                .flatten()
                .map(Choice::label))
            && (q.reading.is_none() || self.reading == q.reading)
    }
}
impl Catalog {
    pub(in crate::desktop) fn question_gate(
        &self,
        tx: &Connection,
        user: &str,
        lang: Language,
    ) -> Result<&Gate, Error> {
        let level = tx.query_row(
            "SELECT learner_level FROM learner_language_profiles WHERE user_id=?1 AND language=?2
             UNION ALL SELECT learner_level FROM learner_profiles WHERE user_id=?1 AND target_language=?2 LIMIT 1",
            params![user, lang.code()], |r| r.get::<_, String>(0),
        ).optional()?.unwrap_or_else(|| "NOVICE".into());
        self.gates.get(&level).ok_or(Error::Invalid)
    }

    pub fn questions(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
    ) -> Result<Vec<Question>, PrepareError> {
        let mut db = self.checked_reader(path)?;
        let tx = db.transaction()?;
        let gate = self.question_gate(&tx, user, lang)?;
        let locked = self.locked_skills(&tx, user, lang)?;
        let mut query = tx.prepare(
            "SELECT * FROM quiz_questions WHERE user_id IN (?1,'default_user') AND language=?2
             ORDER BY created_at DESC LIMIT 50",
        )?;
        let mut rows = query.query(params![user, lang.code()])?;
        let mut result = vec![];
        while let Some(row) = rows.next()? {
            let skill: String = row.get("tested_skill_id")?;
            if (!skill.is_empty() && language(&skill) != lang)
                || gate.blocked.contains(&skill)
                || locked.contains(&skill)
                || ui_type(&row.get::<_, String>("type")?).is_none()
            {
                continue;
            }
            let difficulty = row.get::<_, i64>("difficulty")?;
            if difficulty > gate.cap {
                continue;
            }
            let mut question = Question::read(row)?;
            question.difficulty_tier = u8::try_from(difficulty)
                .ok()
                .filter(|n| (1..=5).contains(n));
            result.push(question);
        }
        Ok(result)
    }
    pub fn save_questions(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        items: &[Question],
        now: i64,
    ) -> Result<Vec<String>, PrepareError> {
        let mut ids = HashSet::new();
        if items.is_empty() || items.len() > 50 {
            return Err(Error::Invalid.into());
        }
        for q in items {
            q.validate(lang)?;
            if !ids.insert(&q.id) {
                return Err(Error::Invalid.into());
            }
        }
        self.checked_write(path, user, |tx| {
            let created = timestamp(now)?;
            let mut stmt = tx.prepare("SELECT * FROM quiz_questions WHERE id=?1")?;
            for q in items {
                let mut rows = stmt.query([&q.id])?;
                if let Some(row) = rows.next()? {
                    // Generation can already have collected this question with richer metadata.
                    if row.get::<_, String>("user_id")? != user
                        || row.get::<_, String>("language")? != lang.code()
                        || !Question::read(row)?.matches(q)
                    {
                        return Err(Error::Stale);
                    }
                    tx.execute(
                        "UPDATE quiz_questions SET category=?2 WHERE id=?1 AND category<>?2",
                        params![q.id, q.category],
                    )?;
                } else {
                    q.insert(tx, user, lang, &created)?;
                }
            }
            Ok(items.iter().map(|q| q.id.clone()).collect())
        })
    }
}
