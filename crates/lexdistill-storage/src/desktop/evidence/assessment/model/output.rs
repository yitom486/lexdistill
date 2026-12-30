//! Validate the entire reply in one transaction. Only the host supplies the
//! excerpt (when supplied), skill, level, provenance, version and verdict.
use super::*;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Batch {
    questions: Vec<Draft>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Draft {
    number: usize,
    passage: Option<String>,
    prompt: String,
    #[serde(default)]
    options: Option<Vec<String>>,
    answer: String,
    quote: String,
    explanation: String,
}

fn field(value: &str, max: usize) -> Result<(), Error> {
    check(
        !value.is_empty()
            && value.trim_matches(js_space) == value
            && !value.chars().any(forbidden)
            && value.encode_utf16().count() <= max,
    )
}

pub(super) fn split_guidance(
    p: &QuestionPreview,
    mut reply: Value,
) -> Result<(Value, Option<Value>), Error> {
    if !matches!(p.source, QuestionSource::Focus { .. }) {
        return Ok((reply, None));
    }
    let guidance = reply
        .as_object_mut()
        .and_then(|v| v.remove("guidance"))
        .ok_or(Error::Invalid)?;
    let profile = &p.payload["profile"];
    let basis = text(&guidance["basis"])?;
    check(
        guidance.as_object().is_some_and(|v| v.len() == 3)
            && profile["priority"] == basis
            && number(&profile[basis]["total"])? > 0,
    )?;
    for field_name in ["method", "next"] {
        let s = text(&guidance[field_name])?;
        field(s, 400)?;
        check(!s.chars().any(char::is_control))?;
    }
    Ok((reply, Some(guidance)))
}

impl Draft {
    fn content(&self, passage: &str, slot: &Value) -> Result<(Value, Value), Error> {
        field(&self.prompt, 1000)?;
        field(&self.quote, 1000)?;
        field(&self.answer, 500)?;
        field(&self.explanation, 2000)?;
        check(passage.contains(&self.quote))?;
        let kind = text(&slot["type"])?;
        let mut content = json!({"skillId":slot["skillId"],
            "passage":passage,"prompt":self.prompt,"level":slot["level"],"type":kind,"explanation":self.explanation});
        let evidence = match (kind, &self.options) {
            ("choice", Some(options)) => {
                for option in options {
                    field(option, 500)?;
                }
                content["options"] = json!(options);
                content["answer"] = json!(self.answer);
                "quote"
            }
            ("fill", None) => {
                check(
                    self.prompt.matches("___").count() == 1 && self.quote.contains(&self.answer),
                )?;
                content["answers"] = json!([self.answer]);
                "gap"
            }
            _ => return Err(Error::Invalid),
        };
        Ok((content, json!({"kind":evidence,"quote":self.quote})))
    }
}

impl QuestionJob<'_> {
    pub(super) fn drafts(
        &self,
        rules: &Resources,
        tx: &rusqlite::Transaction<'_>,
        model: &str,
        reply: Value,
        now: i64,
    ) -> Result<Value, Error> {
        let p = self.preview;
        let batch: Batch = serde_json::from_value(reply).map_err(|_| Error::Invalid)?;
        let (targets, mut provenance) = match &p.source {
            QuestionSource::Material(material) => (
                array(&p.payload["excerpts"])?,
                json!({"kind":"ai","label":text(&material["label"])?.trim_matches(js_space),
                    "rights":material["rights"],"url":material["url"],"parser":"reading-ai-v1"}),
            ),
            QuestionSource::Focus { .. } => (
                array(&p.payload["slots"])?,
                json!({"kind":"ai","label":"AI 定向练习","rights":"AI 生成","url":null,"parser":"focus-ai-v1"}),
            ),
            QuestionSource::Syllabus { .. } => (
                array(&p.payload["slots"])?,
                json!({"kind":"ai","label":"AI 大纲补题","rights":"AI 生成","url":null,"parser":"syllabus-ai-v1"}),
            ),
            QuestionSource::Blind(_) => return Err(Error::Invalid),
        };
        check(batch.questions.len() == targets.len())?;
        provenance["runtime"] = json!(self.request.runtime);
        provenance["model"] = json!(model);
        provenance["effort"] = json!(self.request.effort);
        provenance["digest"] = json!(p.token);
        let mut ids = Vec::with_capacity(targets.len());
        let mut generated = HashSet::new();
        // Validate every item before registering any material from this batch.
        let mut changes = Vec::with_capacity(targets.len());
        for (i, (draft, target)) in batch.questions.iter().zip(targets).enumerate() {
            check(draft.number == i + 1)?;
            let (content, evidence) = match &p.source {
                QuestionSource::Material(_) => {
                    check(draft.passage.is_none())?;
                    let slot = json!({"skillId":format!("{}.reading.comprehension",prefix(p.lang)),
                        "type":p.payload["type"],"level":null});
                    draft.content(text(target)?, &slot)?
                }
                QuestionSource::Syllabus { .. } | QuestionSource::Focus { .. } => {
                    let passage = draft.passage.as_deref().ok_or(Error::Invalid)?;
                    field(passage, rules.max_excerpt_chars)?;
                    check(passage.encode_utf16().count() >= 10)?;
                    let key = material_key(p.lang, passage)?;
                    check(generated.insert(key))?;
                    draft.content(passage, target)?
                }
                QuestionSource::Blind(_) => return Err(Error::Invalid),
            };
            rules.validate("content", &content)?;
            item::validate(&content, p.lang).map_err(|_| Error::Invalid)?;
            check(
                rules
                    .draft_rules
                    .conflict(&content, &evidence, p.lang)?
                    .is_none(),
            )?;
            provenance["evidence"] = evidence;
            let keys = item::Keys::new(&content, &p.user, p.lang)?;
            ids.push(keys.version.clone());
            let external = format!("{}-{}", self.request.id, draft.number);
            changes.push((external, keys, provenance.clone()));
        }
        if !generated.is_empty() {
            materials::ensure_new(rules, tx, &p.user, p.lang, &generated)
                .map_err(|_| Error::Invalid)?;
        }
        for (external, keys, provenance) in changes {
            item::register(
                rules,
                tx,
                &p.user,
                p.lang,
                &provenance,
                vec![(external, keys)],
                now,
            )?;
        }
        Ok(json!({"requestId":self.request.id,"versionIds":ids}))
    }

    pub(super) fn verdict(
        &self,
        rules: &Resources,
        model: &str,
        reply: Value,
        content: &Value,
    ) -> Result<Value, Error> {
        check(reply.as_object().is_some_and(|o| o.len() == 1))?;
        let verdict = match reply.get("answer") {
            Some(answer) => {
                item::choice(text(answer)?, array(&content["options"])?.len())?;
                if *answer == content["answer"] {
                    "agree"
                } else {
                    "disagree"
                }
            }
            None => {
                let code = text(&reply["verdict"])?;
                check(matches!(code, "ambiguous" | "unsupported" | "mismatch"))?;
                code
            }
        };
        let result = json!({"requestId":self.request.id,"versionId":self.preview.token,"modelId":model,
            "verdict":verdict,"answer":reply["answer"]});
        rules.validate("blind", &result)?;
        Ok(result)
    }
}
