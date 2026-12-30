//! One verified snapshot per history request. No answers or writing feedback leave the history reader.
mod assessment;
mod exam;
mod generation;
mod grading;
mod groups;
mod proposal;
mod reading;
mod records;
mod topics;
use super::{
    Error,
    cards::Language,
    catalog::{Catalog, PrepareError},
};
pub use assessment::{
    AssessmentRead, AssessmentWrite, Preview, QuestionJob, QuestionPreview, QuestionRequest,
    QuestionSource, QuestionStop,
};
use chrono::{DateTime, NaiveDate};
pub use exam::Goal;
pub use generation::{
    GenerationAnswer, GenerationAudioRead, GenerationRead, GenerationTask, PaperView, PresetError,
};
pub use grading::Grading;
pub(super) use groups::collator;
pub use reading::ReadingTemplate;
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::OnceLock,
};
pub(super) use topics::topic;

#[derive(Deserialize)]
pub(super) struct Resources {
    pub(super) practice_rule_feedback: Value,
    proposal_rules: HashMap<String, proposal::Rules>,
    generation_defaults: Value,
    reading_templates: HashMap<String, Vec<Value>>,
    questions: Vec<Value>,
    transfer: Value,
    topics: Value,
    presets: Value,
    preset_policy: Value,
    shared: HashSet<String>,
    minimum: usize,
    reading_skill: String,
    priority: HashMap<String, u8>,
    checks: HashMap<String, assessment::ReadingCheck>,
    check_provenance: Value,
    draft_rules: assessment::DraftRules,
    max_archive_bytes: usize,
    max_question_rows: usize,
    max_excerpt_chars: usize,
    #[serde(rename = "modelRequestLimitMs")]
    model_request_limit_ms: i64,
    schemas: HashMap<String, Value>,
    #[serde(skip)]
    validators: OnceLock<Result<HashMap<String, jsonschema::Validator>, ()>>,
}

impl Resources {
    pub(super) fn validate(&self, key: &str, value: &Value) -> Result<(), Error> {
        // These schemas come from the bundled protocol, never from the database.
        let validators = self
            .validators
            .get_or_init(|| {
                self.schemas
                    .iter()
                    .map(|(name, schema)| {
                        let validator = jsonschema::options()
                            .should_validate_formats(true)
                            .build(schema)
                            .map_err(|_| ())?;
                        Ok((name.clone(), validator))
                    })
                    .collect()
            })
            .as_ref()
            .map_err(|_| Error::Invalid)?;
        check(validators.get(key).is_some_and(|v| v.is_valid(value)))
    }
    pub(super) fn parse(&self, key: &str, raw: String) -> Result<Value, Error> {
        let value = serde_json::from_str(&raw).map_err(|_| Error::Invalid)?;
        self.validate(key, &value)?;
        Ok(value)
    }
}

fn check(ok: bool) -> Result<(), Error> {
    if ok { Ok(()) } else { Err(Error::Invalid) }
}
fn text(v: &Value) -> Result<&str, Error> {
    v.as_str().ok_or(Error::Invalid)
}
fn number(v: &Value) -> Result<u64, Error> {
    v.as_u64().ok_or(Error::Invalid)
}
fn array(v: &Value) -> Result<&[Value], Error> {
    v.as_array().map(Vec::as_slice).ok_or(Error::Invalid)
}
pub(super) fn hash(value: impl Serialize) -> Result<String, Error> {
    let mut digest = Sha256::new();
    serde_json::to_writer(&mut digest, &value).map_err(|_| Error::Invalid)?;
    Ok(format!("{:x}", digest.finalize()))
}
fn millis(s: &str) -> Result<i64, Error> {
    DateTime::parse_from_rfc3339(s)
        .map(|t| t.timestamp_millis())
        .map_err(|_| Error::Invalid)
}
fn day(s: &str) -> Result<String, Error> {
    let d = s.get(..10).ok_or(Error::Invalid)?;
    check(
        d.parse::<NaiveDate>()
            .is_ok_and(|date| date.to_string() == d),
    )?;
    Ok(d.into())
}
pub(super) fn prefix(lang: Language) -> &'static str {
    if lang == Language::Ja {
        "jp"
    } else {
        lang.code()
    }
}

// Field order is part of the v1.6 inputVersion contract (JSON.stringify after protocol parsing).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    #[serde(skip)]
    topic: Option<&'static str>,
    source: &'static str,
    skill_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    task: Option<Task>,
    #[serde(skip_serializing_if = "Option::is_none")]
    writing: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    new_material: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<Target>,
    #[serde(rename = "ref")]
    reference: String,
    day: String,
    round: Option<u32>,
    seen: &'static str,
    assistance: String,
    grading: &'static str,
    correct: Option<u64>,
    total: u64,
}
#[derive(Serialize, PartialEq, Eq, Hash, Clone)]
struct Task {
    kind: String,
    #[serde(rename = "type")]
    kind_of_question: String,
    level: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Target {
    paper_id: String,
    ordinal: usize,
    archived: bool,
    version_id: String,
    origin_id: String,
    opened_at: String,
    submitted_at: String,
    #[serde(skip)]
    opened: i64,
    #[serde(skip)]
    submitted: i64,
}
impl Entry {
    fn new(
        source: &'static str,
        reference: String,
        date: &str,
        skill_id: String,
    ) -> Result<Self, Error> {
        check(!skill_id.is_empty() && skill_id.encode_utf16().count() <= 256)?;
        Ok(Self {
            topic: None,
            source,
            reference,
            day: day(date)?,
            skill_id,
            task: None,
            writing: None,
            new_material: None,
            target: None,
            round: None,
            seen: "unknown",
            assistance: "unknown".into(),
            grading: "key",
            correct: None,
            total: 1,
        })
    }
    fn exposure(&mut self, repeated: bool) {
        self.seen = if repeated { "repeat" } else { "first-recorded" };
    }
}
pub const PRACTICE_PAGE_SIZE: usize = 10;

impl Catalog {
    pub fn practice_history(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        offset: u32,
    ) -> Result<Value, PrepareError> {
        let mut db = self.checked_reader(path)?;
        let tx = db.transaction()?;
        let mut entries = Vec::new();
        let rules = &self.evidence;
        rules.reading(&tx, user, lang, &mut entries)?;
        rules.exam_entries(&tx, user, lang, &mut entries)?;
        records::quizzes(&tx, user, lang, &mut entries)?;
        records::pending(&tx, user, lang, &mut entries)?;
        rules.writing(&tx, user, lang, &mut entries)?;
        rules.assessment(&tx, user, lang, &mut entries)?;
        tx.commit()?;
        entries.sort_unstable_by(|a, b| b.day.cmp(&a.day).then(a.reference.cmp(&b.reference)));
        let input_version = hash((user, lang, &entries))?;
        let groups = groups::summarize(&entries, rules.minimum)?;
        let start = (offset as usize).min(entries.len());
        let page = &entries[start..(start + PRACTICE_PAGE_SIZE).min(entries.len())];
        Ok(
            json!({"userId":user,"language":lang,"algorithmId":"practice-history","algorithmVersion":"1.6.0",
            "inputVersion":input_version,"observations":entries.len(),"entries":page,"groups":groups}),
        )
    }
}
