//! Only immutable, locally previewed data can reach a model. No lock is held
//! during the call. Both dispatch and completion revalidate the original scope.
use super::*;
use crate::desktop::changed;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
mod output;

pub enum QuestionSource {
    Material(Value),
    Syllabus { syllabus: Value, token: String },
    Focus { paper_id: String, ordinal: usize },
    Blind(String),
}

pub struct QuestionPreview {
    path: PathBuf,
    user: String,
    lang: Language,
    source: QuestionSource,
    token: String,
    payload: Value,
    consent: Option<Consent>,
}

struct Consent {
    issued: i64,
    used: AtomicBool,
}

impl QuestionPreview {
    pub fn payload(&self) -> &Value {
        &self.payload
    }
    pub fn focus_available(&self, now: i64) -> bool {
        self.consent.as_ref().is_some_and(|c| {
            (0..300_000).contains(&now.saturating_sub(c.issued)) && !c.used.load(Ordering::Relaxed)
        })
    }
    pub fn version(&self) -> Option<&str> {
        match &self.source {
            QuestionSource::Blind(id) => Some(id),
            _ => None,
        }
    }
    pub fn belongs_to(&self, path: &Path, user: &str, lang: Language) -> bool {
        self.path == path && self.user == user && self.lang == lang
    }
}

pub struct QuestionRequest {
    pub id: String,
    pub runtime: String,
    pub model: Option<String>,
    pub effort: Option<String>,
}

pub struct QuestionJob<'a> {
    preview: &'a QuestionPreview,
    request: QuestionRequest,
    digest: String,
    started: i64,
}

pub enum QuestionStop {
    Cancelled,
    Failed,
    Unconfirmed,
}

fn plain(s: &str) -> bool {
    !s.is_empty()
        && s.trim() == s
        && s.encode_utf16().count() <= 180
        && !s.chars().any(char::is_control)
}

fn key(s: &str) -> bool {
    (1..=128).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}

fn blind(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
    id: &str,
    now: i64,
    active: Option<&str>,
) -> Result<Value, Error> {
    let (item, state) = library::ai_version(rules, db, user, lang, id, now)?;
    let ok = match active {
        None => {
            state.is_null() || matches!(state["verdict"].as_str(), Some("failed" | "cancelled"))
        }
        Some(request) => state["verdict"] == "running" && state["requestId"] == request,
    };
    check(
        ok && item.state == "pending"
            && item.content["type"] == "choice"
            && rules
                .draft_rules
                .conflict(&item.content, &item.source["evidence"], lang)?
                .is_none(),
    )?;
    Ok(item.content)
}

// This whitelist is also the complete data shown in the consent screen.
fn public_question(lang: Language, c: &Value) -> Value {
    json!({"language":lang,"passage":c["passage"],"prompt":c["prompt"],"options":c["options"]})
}

impl QuestionSource {
    fn validate(
        &self,
        rules: &Resources,
        db: &Connection,
        user: &str,
        lang: Language,
        now: i64,
    ) -> Result<(String, Value), PrepareError> {
        match self {
            Self::Material(input) => {
                let data = materials::preview(rules, db, user, lang, input.clone())?;
                let m = &data["material"];
                check(plain(text(&m["label"])?))?;
                let mut excerpts = vec![m["text"].clone()];
                if let Some(more) = m.get("additional") {
                    excerpts.extend_from_slice(array(more)?);
                }
                Ok((
                    text(&data["token"])?.into(),
                    json!({"language":lang,"type":m["type"],"excerpts":excerpts}),
                ))
            }
            Self::Syllabus { syllabus, token } => {
                let plan = coverage::evaluate(rules, db, user, lang, syllabus)?;
                if plan.data["token"] != *token || plan.waiting || plan.slots.is_empty() {
                    return Err(Error::Stale.into());
                }
                Ok((token.clone(), json!({"language":lang,"slots":plan.slots})))
            }
            Self::Focus { paper_id, ordinal } => {
                let (payload, token) = preview::focus(rules, db, user, lang, paper_id, *ordinal)?;
                Ok((token, payload))
            }
            Self::Blind(id) => {
                let q = blind(rules, db, user, lang, id, now, None)?;
                Ok((id.clone(), public_question(lang, &q)))
            }
        }
    }
}

impl Catalog {
    pub fn preview_questions(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        source: QuestionSource,
        now: i64,
    ) -> Result<QuestionPreview, PrepareError> {
        let mut db = self.checked_reader(path)?;
        let tx = db.transaction()?;
        let (token, payload) = source.validate(&self.evidence, &tx, user, lang, now)?;
        tx.commit()?;
        Ok(QuestionPreview {
            path: path.to_owned(),
            user: user.to_owned(),
            lang,
            consent: matches!(source, QuestionSource::Focus { .. }).then(|| Consent {
                issued: now,
                used: AtomicBool::new(false),
            }),
            source,
            token,
            payload,
        })
    }

    pub fn begin_questions<'a>(
        &self,
        p: &'a QuestionPreview,
        r: QuestionRequest,
        now: i64,
    ) -> Result<QuestionJob<'a>, PrepareError> {
        check(
            key(&r.id)
                && key(&r.runtime)
                && r.model.as_deref().is_none_or(plain)
                && r.effort.as_deref().is_none_or(plain),
        )?;
        if let Some(consent) = &p.consent
            && (!p.focus_available(now) || consent.used.swap(true, Ordering::Relaxed))
        {
            return Err(Error::Stale.into());
        }
        let rules = &self.evidence;
        let digest = hash((
            "questions-v1",
            &p.user,
            p.lang,
            &p.token,
            &r.id,
            &r.runtime,
            &r.model,
            &r.effort,
        ))?;
        self.checked_transaction(&p.path, &p.user, |tx| {
            let (token, payload) = p.source.validate(rules, tx, &p.user, p.lang, now)?;
            check(token == p.token && payload == p.payload)?;
            let at = timestamp(now)?;
            let code = p.lang.code();
            let cutoff = timestamp(now.saturating_sub(rules.model_request_limit_ms))?;
            // A crashed process cannot silently retry. Keep its receipt for reconciliation.
            tx.execute(
                "UPDATE assessment_model_requests SET status='unconfirmed',finished_at=?3
                 WHERE user_id=?1 AND language=?2 AND action='questions'
                   AND status='running' AND started_at<=?4",
                params![p.user, code, at, cutoff],
            )?;
            let n = tx.execute(
                "INSERT INTO assessment_model_requests
                 (user_id,language,request_id,action,request_hash,token,runtime_id,model_id,effort,status,started_at)
                 VALUES(?1,?2,?3,'questions',?4,?5,?6,?7,?8,'running',?9) ON CONFLICT DO NOTHING",
                params![p.user,code,r.id,digest,token,r.runtime,
                    r.model.as_deref().unwrap_or("default"),r.effort,at],
            )?;
            if n != 1 { return Err(Error::Stale.into()); }
            Ok(())
        })?;
        Ok(QuestionJob {
            preview: p,
            request: r,
            digest,
            started: now,
        })
    }

    pub fn stop_questions(
        &self,
        job: &QuestionJob<'_>,
        stop: QuestionStop,
        now: i64,
    ) -> Result<(), PrepareError> {
        let status = match stop {
            QuestionStop::Failed => "failed",
            QuestionStop::Cancelled => "cancelled",
            QuestionStop::Unconfirmed => "unconfirmed",
        };
        let p = job.preview;
        self.checked_write(&p.path, &p.user, |tx| {
            job.finish(tx, now, status, None, None)
        })
    }

    pub fn complete_questions(
        &self,
        job: &QuestionJob<'_>,
        model: &str,
        reply: Value,
        now: i64,
    ) -> Result<Value, PrepareError> {
        let p = job.preview;
        let rules = &self.evidence;
        check(
            plain(model)
                && job.request.model.as_deref().is_none_or(|v| v == model)
                && now >= job.started
                && now - job.started < rules.model_request_limit_ms,
        )?;
        self.checked_transaction(&p.path, &p.user, |tx| {
            // Guidance is transient. Persist only the usual request and version IDs.
            let (reply, guidance) = output::split_guidance(p, reply)?;
            let mut result = match &p.source {
                QuestionSource::Material(_)
                | QuestionSource::Syllabus { .. }
                | QuestionSource::Focus { .. } => {
                    let (token, payload) = p.source.validate(rules, tx, &p.user, p.lang, now)?;
                    check(token == p.token && payload == p.payload)?;
                    job.drafts(rules, tx, model, reply, now)?
                }
                QuestionSource::Blind(id) => {
                    let q = blind(rules, tx, &p.user, p.lang, id, now, Some(&job.request.id))?;
                    check(public_question(p.lang, &q) == p.payload)?;
                    job.verdict(rules, model, reply, &q)?
                }
            };
            job.finish(tx, now, "completed", Some(model), Some(&result))?;
            if let Some(guidance) = guidance {
                result["guidance"] = guidance;
            }
            Ok(result)
        })
    }
}

impl QuestionJob<'_> {
    fn finish(
        &self,
        db: &Connection,
        now: i64,
        status: &str,
        model: Option<&str>,
        result: Option<&Value>,
    ) -> Result<(), Error> {
        let p = self.preview;
        let r = &self.request;
        changed(db.execute(
            "UPDATE assessment_model_requests
             SET status=?1,finished_at=?2,model_id=coalesce(?3,model_id),result_json=?4
             WHERE user_id=?5 AND language=?6 AND request_id=?7 AND action='questions' AND status='running'
               AND request_hash=?8 AND token=?9 AND started_at=?10 AND runtime_id=?11 AND model_id=?12 AND effort IS ?13",
            params![
                status, timestamp(now.max(self.started))?, model, result.map(Value::to_string),
                p.user, p.lang.code(), r.id, self.digest, p.token, timestamp(self.started)?,
                r.runtime, r.model.as_deref().unwrap_or("default"), r.effort,
            ],
        )?)
    }
}
