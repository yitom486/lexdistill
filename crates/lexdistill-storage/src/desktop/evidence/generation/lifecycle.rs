//! Persistent generation state. The Gateway owns live TurnForge sessions and holds the
//! per-task guard until the model, audio tools and session have all finished closing.
use super::*;
use crate::desktop::{changed, timestamp};
use rusqlite::Transaction;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateTask {
    task_id: String,
    session_id: String,
    turn_id: String,
    expires_at: String,
    config: Value,
    blueprint: Option<Value>,
    run_limits: Value,
    objective: Option<String>,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum GenerationTask {
    Create(Box<CreateTask>),
    Snapshot {
        task_id: String,
    },
    Start {
        task_id: String,
    },
    State {
        task_id: String,
        running: bool,
        last: Option<LastRun>,
    },
    Finish {
        task_id: String,
        session_id: String,
        turn_id: String,
        status: Terminal,
    },
    Cancel {
        task_id: String,
    },
    Recover {
        task_ids: Vec<String>,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(
    tag = "status",
    rename_all = "UPPERCASE",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum LastRun {
    Completed { paper_id: String },
    Failed { code: String },
}
#[derive(Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum Terminal {
    Completed,
    Cancelled,
}

// Tool registration compares the frozen JSON with the canonical JS representation.
// Task keys are protocol-defined ASCII strings.
fn canonical(mut v: Value) -> String {
    v.sort_all_objects();
    v.to_string()
}

fn cancel(tx: &Transaction<'_>, user: &str, task: &str) -> Result<bool, Error> {
    check(valid_id(task))?;
    if !tx
        .prepare("SELECT 1 FROM generation_tasks WHERE id=? AND user_id=? AND status='ACTIVE'")?
        .exists([task, user])?
    {
        return Ok(false);
    }
    tx.execute(
        "DELETE FROM bank_audio_assets WHERE task_id=? AND status='RUNNING'",
        [task],
    )?;
    changed(tx.execute("UPDATE generation_tasks SET status='CANCELLED' WHERE id=? AND user_id=? AND status='ACTIVE'",[task,user])?)?;
    Ok(true)
}

struct Tasks<'a> {
    rules: &'a Resources,
    user: &'a str,
    now: i64,
}

impl Tasks<'_> {
    fn snapshot(&self, tx: &Transaction<'_>, task: &str) -> Result<Value, Error> {
        check(valid_id(task))?;
        let language:String=tx.query_row("SELECT json_extract(config_json,'$.language') FROM generation_tasks WHERE id=? AND user_id=?",
        [task,self.user],|r|r.get(0)).optional()?.ok_or(Error::NotFound)?;
        History {
            db: tx,
            user: self.user,
            lang: Language::parse(&language)?,
            rules: self.rules,
            now: self.now,
        }
        .detail(task)
    }

    fn validate_start(&self, tx: &Transaction<'_>, data: &Value) -> Result<(), Error> {
        let config = &data["config"];
        let bp = &data["blueprint"];
        if !bp.is_null() {
            let n = number(&bp["totalItems"])?;
            check(n <= number(&config["maxPaperItems"])? && n <= number(&config["maxQuestions"])?)?;
            for (category, count) in bp["categoryCounts"].as_object().ok_or(Error::Invalid)? {
                check(
                    number(count)?
                        <= config["categoryLimits"][category]
                            .as_u64()
                            .unwrap_or_default(),
                )?;
            }
            check(
                bp["categoryCounts"]["LISTENING"]
                    .as_u64()
                    .unwrap_or_default()
                    == 0
                    || number(&config["maxAudio"])? > 0,
            )?;
        }
        for scope in array(&config["textbookScopes"])? {
            let raw: Option<String> = tx
                .query_row(
                    "SELECT chapters_json FROM documents WHERE id=? AND user_id=? AND language=?",
                    params![
                        text(&scope["documentId"])?,
                        self.user,
                        text(&config["language"])?
                    ],
                    |r| r.get(0),
                )
                .optional()?
                .flatten();
            let manifest = self
                .rules
                .parse("chapterManifest", raw.ok_or(Error::Invalid)?)?;
            check(
                array(&manifest)?
                    .iter()
                    .any(|c| c["id"] == scope["chapterId"]),
            )?;
        }
        Ok(())
    }

    fn create(&self, tx: &Transaction<'_>, input: CreateTask) -> Result<Value, Error> {
        let user = self.user;
        let CreateTask {
            task_id,
            session_id,
            turn_id,
            expires_at,
            config,
            blueprint,
            run_limits,
            objective,
        } = input;
        check(valid_id(&task_id) && valid_id(&session_id) && valid_id(&turn_id))?;
        let expiry = millis(&expires_at)?;
        check(expiry > self.now)?;
        let expiry = timestamp(expiry)?;
        let now = timestamp(self.now)?;
        let objective = objective
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let config = canonical(config);
        let blueprint = blueprint.map(canonical);
        let limits = canonical(run_limits);
        let fields = params![
            task_id, user, session_id, turn_id, config, expiry, now, blueprint, limits, objective
        ];
        let created = tx.execute(
            "INSERT INTO generation_tasks(id, user_id, session_id, turn_id, config_json, status,
                expires_at, created_at, blueprint_json, limits_json, objective_text)
             VALUES(?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING",
            fields,
        )?;
        if created == 0 {
            let same = tx.prepare(
                "SELECT 1 FROM generation_tasks WHERE id=? AND user_id=? AND session_id=? AND turn_id=?
                 AND config_json=? AND expires_at=? AND blueprint_json IS ? AND limits_json=? AND objective_text IS ?",
            )?.exists(params![
                task_id, user, session_id, turn_id, config, expiry, blueprint, limits, objective
            ])?;
            if !same {
                return Err(Error::Stale);
            }
        }
        let data = self.snapshot(tx, &task_id)?;
        if created != 0 {
            self.validate_start(tx, &data)?;
        }
        Ok(data["binding"].clone())
    }

    fn apply(&self, tx: &Transaction<'_>, request: GenerationTask) -> Result<Value, Error> {
        use GenerationTask::*;
        let user = self.user;
        match request {
            Create(input) => self.create(tx, *input),
            Snapshot { task_id } => self.snapshot(tx, &task_id),
            Start { task_id } => {
                let data = self.snapshot(tx, &task_id)?;
                if data["status"] == "ACTIVE" && data["isExpired"] == false {
                    self.validate_start(tx, &data)?;
                }
                Ok(data)
            }
            State {
                task_id,
                running,
                last,
            } => {
                let data = self.snapshot(tx, &task_id)?;
                match &last {
                    Some(LastRun::Completed { paper_id }) => check(
                        data["status"] == "COMPLETED"
                            && array(&data["papers"])?
                                .iter()
                                .any(|p| p["paperId"] == *paper_id),
                    )?,
                    Some(LastRun::Failed { code }) => check(valid_id(code))?,
                    None => {}
                }
                Ok(json!({"taskId":task_id,"status":data["status"],"running":running,"last":last}))
            }
            Cancel { task_id } => {
                cancel(tx, user, &task_id)?;
                self.snapshot(tx, &task_id)
            }
            Recover { task_ids } => {
                check(task_ids.len() <= 500)?;
                let mut recovered = vec![];
                for id in task_ids {
                    if cancel(tx, user, &id)? {
                        recovered.push(id);
                    }
                }
                Ok(json!({"recovered":recovered}))
            }
            Finish {
                task_id,
                session_id,
                turn_id,
                status,
            } => {
                let data = self.snapshot(tx, &task_id)?;
                let binding = &data["binding"];
                check(binding["sessionId"] == session_id && binding["turnId"] == turn_id)?;
                let target = match status {
                    Terminal::Completed => "COMPLETED",
                    Terminal::Cancelled => "CANCELLED",
                };
                if data["status"] != target {
                    if data["status"] != "ACTIVE" {
                        return Err(Error::Stale);
                    }
                    check(
                        target != "COMPLETED"
                            || (data["isExpired"] == false && !array(&data["papers"])?.is_empty()),
                    )?;
                    check(
                        !tx.prepare(
                            "SELECT 1 FROM bank_audio_assets WHERE task_id=? AND status='RUNNING'",
                        )?
                        .exists([&task_id])?,
                    )?;
                    changed(tx.execute("UPDATE generation_tasks SET status=? WHERE id=? AND user_id=? AND status='ACTIVE'",[target,&task_id,user])?)?;
                }
                Ok(json!({"taskId":task_id,"status":target}))
            }
        }
    }
}

impl Catalog {
    pub(in crate::desktop) fn generation_task(
        &self,
        path: &Path,
        user: &str,
        request: GenerationTask,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let tasks = Tasks {
            rules: &self.evidence,
            user,
            now: ms,
        };
        let data = if matches!(
            request,
            GenerationTask::Snapshot { .. }
                | GenerationTask::Start { .. }
                | GenerationTask::State { .. }
        ) {
            let mut db = self.checked_reader(path)?;
            tasks.apply(&db.transaction()?, request)?
        } else {
            self.checked_write(path, user, |tx| tasks.apply(tx, request))?
        };
        Ok(json!({"operation":"studyGenerationTasks","userId":user,"data":data}))
    }
}
