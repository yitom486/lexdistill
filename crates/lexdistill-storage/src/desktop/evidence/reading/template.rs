//! Render only the embedded local templates. Live news stays outside this command.
use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReadingTemplate {
    request_id: String,
    language: Language,
    topic: String,
    difficulty: u8,
}

// Expand only string values in trusted catalog content. User text is inserted last,
// so placeholder-like topics, quotes and whitespace are preserved as data.
fn expand(value: &mut Value, id: &str, topic: &str) {
    match value {
        Value::String(s) => *s = s.replace("{{id}}", id).replace("{{topic}}", topic),
        Value::Array(rows) => rows.iter_mut().for_each(|v| expand(v, id, topic)),
        Value::Object(fields) => fields.values_mut().for_each(|v| expand(v, id, topic)),
        _ => {}
    }
}

impl Catalog {
    pub fn generate_reading(
        &self,
        path: &Path,
        user: &str,
        request: ReadingTemplate,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let ReadingTemplate {
            request_id,
            language,
            topic,
            difficulty,
        } = request;
        self.evidence
            .validate("textbookRequestId", &json!(request_id))?;
        check(
            (1..=5).contains(&difficulty)
                && !topic.trim().is_empty()
                && topic.trim() == topic
                && topic.encode_utf16().count() <= 200,
        )?;
        let id = format!("read_ai_{request_id}");
        let mut set = self
            .evidence
            .reading_templates
            .get(language.code())
            .and_then(|levels| levels.get(usize::from(difficulty) - 1))
            .cloned()
            .ok_or(Error::Invalid)?;
        expand(&mut set, &id, &topic);
        let fields = set.as_object_mut().ok_or(Error::Invalid)?;
        fields.insert("id".into(), json!(id));
        fields.insert(
            "language".into(),
            json!(language.code().to_ascii_uppercase()),
        );
        fields.insert("topic".into(), json!(topic));
        fields.insert("difficulty".into(), json!(difficulty));
        fields.insert("sourceKind".into(), json!("local_template"));
        fields.insert("origin".into(), json!("ai"));
        let saved = self.save_passage(path, user, &set, ms)?;
        Ok(json!({"userId":user,"requestId":request_id,"data":saved}))
    }
}
