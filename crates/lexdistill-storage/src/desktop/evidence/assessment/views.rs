use super::*;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum AssessmentRead {
    ImportPreview {
        file: Value,
    },
    Profile,
    Next,
    Today,
    #[serde(skip)]
    Stages,
    Library,
    Materials,
    Material {
        id: String,
    },
    Preview {
        material: Value,
    },
    Coverage {
        syllabus: Value,
    },
    Papers,
    Paper {
        id: String,
    },
    Pending,
    Status {
        id: String,
    },
}

impl Catalog {
    pub fn assessment_read(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        request: AssessmentRead,
        now: i64,
    ) -> Result<Value, PrepareError> {
        let mut db = self.checked_reader(path)?;
        let tx = db.transaction()?;
        let rules = &self.evidence;
        let result = match request {
            AssessmentRead::ImportPreview { file } => {
                let input = question_file::decode(rules, file)?;
                question_import::plan(rules, &tx, user, lang, input)?.preview
            }
            AssessmentRead::Profile => profile::read(rules, &tx, user, lang, now)?,
            AssessmentRead::Today => recommend::today(rules, &tx, user, lang, now)?,
            AssessmentRead::Stages => recommend::stages(rules, &tx, user, lang)?,
            AssessmentRead::Next => recommend::next(rules, &tx, user, lang, now)?,
            AssessmentRead::Materials => materials::catalog(rules, &tx, user, lang)?,
            AssessmentRead::Material { id } => materials::detail(rules, &tx, user, lang, &id)?,
            AssessmentRead::Preview { material } => {
                materials::preview(rules, &tx, user, lang, material)?
            }
            AssessmentRead::Coverage { syllabus } => {
                coverage::evaluate(rules, &tx, user, lang, &syllabus)?.data
            }
            AssessmentRead::Library => library::catalog(rules, &tx, user, lang)?,
            AssessmentRead::Pending => library::pending(rules, &tx, user, lang, now)?,
            AssessmentRead::Status { id } => library::status(rules, &tx, user, lang, &id, now)?,
            AssessmentRead::Papers => list(rules, &tx, user, lang)?,
            AssessmentRead::Paper { id } => detail(rules, &tx, user, lang, &id)?,
        };
        tx.commit()?;
        Ok(result)
    }
}

fn list(rules: &Resources, db: &Connection, user: &str, lang: Language) -> Result<Value, Error> {
    // Only inspect headers and ordinals. Loading a list never reads answers.
    let mut query=db.prepare("SELECT p.id,p.mode,p.request_id,p.request_json,p.scorer,p.revision,p.opened_at,p.submitted_at,
        count(i.ordinal) AS n,max(i.ordinal) AS last,min(i.ordinal) AS first
        FROM assessment_papers p LEFT JOIN assessment_paper_items i ON i.paper_id=p.id
        AND i.user_id=p.user_id AND i.language=p.language
        WHERE p.user_id=?1 AND p.language=?2 GROUP BY p.id ORDER BY p.opened_at DESC,p.id DESC")?;
    let mut rows = query.query(params![user, lang.code()])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let n = row.get::<_, u32>("n")?;
        check(
            (1..=50).contains(&n)
                && row.get::<_, u32>("first")? == 0
                && row.get::<_, u32>("last")? == n - 1,
        )?;
        out.push(Paper::header(rules, row, n as usize, lang)?.summary);
    }
    Ok(Value::Array(out))
}

pub(super) fn load(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
    id: &str,
) -> Result<(Paper, Vec<Item>), Error> {
    let mut query =
        db.prepare("SELECT * FROM assessment_papers WHERE user_id=?1 AND language=?2 AND id=?3")?;
    let mut rows = query.query(params![user, lang.code(), id])?;
    let row = rows.next()?.ok_or(Error::NotFound)?;
    snapshot(rules, row, &mut db.prepare(PAPER_ITEMS)?, user, lang)
}

pub(super) fn detail(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
    id: &str,
) -> Result<Value, Error> {
    let (paper, items) = load(rules, db, user, lang, id)?;
    let mut result = paper.summary;
    result["userId"] = json!(user);
    result["language"] = json!(lang);
    result["syllabus"] = paper.request["syllabus"].clone();
    result["scorer"] = json!("objective-v1");
    result["status"] = json!("open");
    // Explicit public projection. A draft may include only the learner's responses.
    result["items"]=Value::Array(items.iter().map(|q|{
        let c=&q.content;
        json!({"type":c["type"],"skillId":c["skillId"],"level":c["level"],"prompt":c["prompt"],
            "passage":c["passage"],"options":c["options"],"source":q.source["label"],
            "sourceKind":q.kind,"sourceRevision":q.revision,"externalId":q.external,
            "versionId":q.version,"state":q.state})
    }).collect());
    if let Some(saved) = paper.answers {
        result["answers"] = saved["answers"].clone();
        result["assistance"] = saved["assistance"].clone();
        if paper.submitted_at.is_some() {
            let mut earned = 0;
            let mut possible = 0;
            let mut review = Vec::new();
            for (i, item) in items.iter().enumerate() {
                let points = paper
                    .slots
                    .get(i)
                    .map(|slot| number(&slot["points"]))
                    .transpose()?
                    .unwrap_or(1);
                possible += points;
                let correct = saved["results"][i] == true;
                if correct {
                    earned += points;
                }
                let c = &item.content;
                let mut entry =
                    json!({"correct":correct,"explanation":c["explanation"],"answer":c["answer"]});
                if c["type"] == "fill" {
                    let answers = array(&c["answers"])?;
                    entry["answer"] = answers.first().ok_or(Error::Invalid)?.clone();
                    if answers.len() > 1 {
                        entry["variants"] = json!(&answers[1..]);
                    }
                }
                if let Some(evidence) = item.source.get("evidence") {
                    entry["evidence"] = evidence.clone();
                }
                review.push(entry);
            }
            result["review"] = Value::Array(review);
            result["score"] = json!({"earned":earned,"possible":possible});
            result["status"] = json!("submitted");
        }
    } else {
        result["answers"] = json!(vec![""; items.len()]);
        result["assistance"] = json!("unknown");
    }
    rules.validate("paper", &result)?;
    Ok(result)
}
