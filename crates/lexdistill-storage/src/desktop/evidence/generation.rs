//! Frozen paper access and answer submissions never acquire a generation runner.
use super::*;
use rusqlite::{OptionalExtension, Row};
mod answer;
mod audio;
mod lifecycle;
pub use lifecycle::GenerationTask;
mod papers;
mod presets;
mod suggestion;
pub use answer::{BankGrade, GenerationAnswer};
pub use audio::GenerationAudioRead;
pub use presets::PresetError;

#[derive(Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum GenerationRead {
    List {},
    Task {
        task_id: String,
    },
    Paper {
        task_id: String,
        paper_id: String,
        view: PaperView,
    },
    Submissions {
        task_id: String,
        paper_id: String,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PaperView {
    Attempt,
    Review,
}

struct History<'a> {
    db: &'a Connection,
    rules: &'a Resources,
    user: &'a str,
    lang: Language,
    now: i64,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.trim() == id && id.encode_utf16().count() <= 200
}

impl Catalog {
    pub fn generation_read(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        request: GenerationRead,
        now: i64,
    ) -> Result<Value, PrepareError> {
        check(valid_id(user))?;
        let mut db = self.checked_reader(path)?;
        let tx = db.transaction()?;
        let history = History {
            db: &tx,
            rules: &self.evidence,
            user,
            lang,
            now,
        };
        let data = match request {
            GenerationRead::List {} => history.list()?,
            GenerationRead::Task { task_id } => history.detail(&task_id)?,
            GenerationRead::Paper {
                task_id,
                paper_id,
                view,
            } => history.paper(&task_id, &paper_id, view)?,
            GenerationRead::Submissions { task_id, paper_id } => {
                history.submissions(&task_id, &paper_id)?
            }
        };
        tx.commit()?;
        Ok(data)
    }
}

fn total(counts: &Value) -> Result<u64, Error> {
    counts
        .as_object()
        .ok_or(Error::Invalid)?
        .values()
        .map(number)
        .sum()
}

impl History<'_> {
    fn config(&self, raw: String) -> Result<Value, Error> {
        let c = self.rules.parse("generationConfig", raw)?;
        check(
            c["language"] == self.lang.code()
                && self
                    .rules
                    .generation_level(self.lang.code(), &c["targetLevel"])?
                && total(&c["categoryLimits"])? > 0
                && number(&c["maxAudio"])? <= number(&c["maxAudioAttempts"])?
                && (c["maxAudio"] == 0 || !c["audio"].is_null()),
        )?;
        Ok(c)
    }

    fn status(&self, row: &Row<'_>) -> Result<Value, Error> {
        let expires: String = row.get("expires_at")?;
        Ok(
            json!({"status":row.get::<_,String>("status")?, "expiresAt":expires,
            "isExpired":millis(&expires)?<=self.now}),
        )
    }

    fn list(&self) -> Result<Value, Error> {
        let mut stmt=self.db.prepare(
            "SELECT t.id,t.status,t.expires_at,t.config_json,
             (SELECT count(*) FROM generation_task_questions q WHERE q.task_id=t.id) AS questions,
             (SELECT count(*) FROM bank_papers p WHERE p.task_id=t.id AND p.user_id=t.user_id) AS papers
             FROM generation_tasks t WHERE t.user_id=? AND json_extract(t.config_json,'$.language')=?
             ORDER BY t.created_at DESC,t.id DESC LIMIT 50")?;
        let mut rows = stmt.query(params![self.user, self.lang.code()])?;
        let mut summaries = vec![];
        while let Some(row) = rows.next()? {
            let config = self.config(row.get("config_json")?)?;
            let papers: u32 = row.get("papers")?;
            let mut value = self.status(row)?;
            value["taskId"] = json!(row.get::<_, String>("id")?);
            value["language"] = json!(self.lang);
            value["targetLevel"] = config["targetLevel"].clone();
            value["usedQuestions"] = json!(row.get::<_, u32>("questions")?);
            value["usedPapers"] = json!(papers);
            value["paperCount"] = json!(papers);
            summaries.push(value);
        }
        let data = Value::Array(summaries);
        self.rules.validate("generationTasks", &data)?;
        Ok(data)
    }

    fn detail(&self, task: &str) -> Result<Value, Error> {
        check(valid_id(task))?;
        let mut stmt=self.db.prepare(
            "SELECT session_id,turn_id,status,expires_at,config_json,blueprint_json,limits_json,
             objective_text,audio_attempts,(SELECT count(*) FROM generation_task_questions q WHERE q.task_id=t.id) AS questions
             FROM generation_tasks t WHERE t.id=? AND t.user_id=?")?;
        let mut rows = stmt.query(params![task, self.user])?;
        let row = rows.next()?.ok_or(Error::NotFound)?;
        let mut data = self.status(row)?;
        data["binding"] = json!({"userId":self.user,"taskId":task,
           "sessionId":row.get::<_,String>("session_id")?, "turnId":row.get::<_,String>("turn_id")?});
        data["config"] = self.config(row.get("config_json")?)?;
        let optional = |column: &str| -> Result<Option<Value>, Error> {
            row.get::<_, Option<String>>(column)?
                .map(|s| serde_json::from_str(&s).map_err(|_| Error::Invalid))
                .transpose()
        };
        data["blueprint"] = optional("blueprint_json")?.unwrap_or(Value::Null);
        let mut limits = self.rules.generation_defaults.clone();
        if let Some(saved) = optional("limits_json")? {
            for (key, value) in saved.as_object().ok_or(Error::Invalid)? {
                limits[key] = value.clone();
            }
        }
        data["runLimits"] = limits;
        data["objective"] = json!(row.get::<_, Option<String>>("objective_text")?);
        let papers = self.paper_summaries(task)?;
        let audio = self
            .db
            .prepare(
                "SELECT a.material_id,a.mime_type,length(a.audio_bytes) FROM bank_audio_assets a
             JOIN bank_materials m ON m.id=a.material_id AND m.user_id=? AND m.language=?
             WHERE a.task_id=? AND a.status='READY'",
            )?
            .query_map(params![self.user, self.lang.code(), task], |r| {
                Ok(json!({"materialId":r.get::<_,String>(0)?,
                "mimeType":r.get::<_,String>(1)?, "byteLength":r.get::<_,u32>(2)?}))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        data["usage"] = json!({"usedQuestions":row.get::<_,u32>("questions")?, "usedAudioAttempts":row.get::<_,u32>("audio_attempts")?,
            "usedPapers":papers.len(),"usedAudio":audio.len()});
        data["papers"] = Value::Array(papers);
        data["audio"] = Value::Array(audio);
        self.rules.validate("generationTask", &data)?;
        let bp = &data["blueprint"];
        if !bp.is_null() {
            check(total(&bp["categoryCounts"])? == number(&bp["totalItems"])?)?;
            if !bp["listeningModes"].is_null() {
                check(
                    total(&bp["listeningModes"])?
                        == bp["categoryCounts"]["LISTENING"].as_u64().unwrap_or(0),
                )?;
            }
        }
        Ok(data)
    }

    fn paper_summaries(&self, task: &str) -> Result<Vec<Value>, Error> {
        let mut stmt=self.db.prepare(
            "SELECT p.id,p.title,i.ordinal,q.id FROM bank_papers p
             LEFT JOIN bank_paper_items i ON i.paper_id=p.id
             LEFT JOIN bank_questions q ON q.id=i.question_id AND q.user_id=p.user_id AND q.language=?
             WHERE p.task_id=? AND p.user_id=? ORDER BY p.created_at,p.id,i.ordinal")?;
        let mut rows = stmt.query(params![self.lang.code(), task, self.user])?;
        let mut papers: Vec<Value> = vec![];
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            if papers.last().is_none_or(|p| p["paperId"] != id) {
                papers.push(json!({"paperId":id,"title":row.get::<_,String>(1)?,"questionIds":[]}));
            }
            let ids = papers.last_mut().ok_or(Error::Invalid)?["questionIds"]
                .as_array_mut()
                .ok_or(Error::Invalid)?;
            check(row.get::<_, u32>(2)? as usize == ids.len())?;
            ids.push(json!(row.get::<_, String>(3)?));
        }
        Ok(papers)
    }
}
