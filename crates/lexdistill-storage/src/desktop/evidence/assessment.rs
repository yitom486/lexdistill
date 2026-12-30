use super::*;
mod coverage;
mod decision;
mod draft_quality;
pub(super) use draft_quality::DraftRules;
mod item;
mod library;
mod materials;
mod model;
pub use model::{QuestionJob, QuestionPreview, QuestionRequest, QuestionSource, QuestionStop};
mod paper_write;
mod preview;
mod profile;
pub use preview::Preview;
mod question_file;
mod question_import;
mod reading_check;
mod recommend;
pub(super) use reading_check::ReadingCheck;
mod views;
use crate::desktop::timestamp;
const DAY: i64 = 86_400_000;
use item::Item;
pub use views::AssessmentRead;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum AssessmentWrite {
    Open {
        input: Value,
    },
    #[serde(skip)]
    Retry {
        input: Value,
    },
    Review {
        input: Value,
    },
    Evidence {
        id: String,
        input: Value,
    },
    Draft {
        id: String,
        input: Value,
    },
    Submit {
        id: String,
        input: Value,
    },
    Import {
        file: Value,
        token: String,
    },
    Archive {
        material: Value,
    },
}

impl Catalog {
    pub fn assessment_write(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        request: AssessmentWrite,
        now: i64,
    ) -> Result<Value, PrepareError> {
        let rules = &self.evidence;
        match request {
            AssessmentWrite::Review { input } => self.checked_write(path, user, |tx| {
                decision::review(rules, tx, user, lang, input, now)
            }),
            AssessmentWrite::Evidence { id, input } => self.checked_write(path, user, |tx| {
                decision::evidence(rules, tx, user, lang, &id, input, now)
            }),
            AssessmentWrite::Open { input } => self.checked_write(path, user, |tx| {
                paper_write::open(rules, tx, user, lang, input, now, false)
            }),
            AssessmentWrite::Retry { input } => self.checked_write(path, user, |tx| {
                paper_write::open(rules, tx, user, lang, input, now, true)
            }),
            AssessmentWrite::Draft { id, input } => self.checked_write(path, user, |tx| {
                paper_write::answer(rules, tx, user, lang, &id, input, None)
            }),
            AssessmentWrite::Submit { id, input } => self.checked_write(path, user, |tx| {
                paper_write::answer(rules, tx, user, lang, &id, input, Some(now))
            }),
            AssessmentWrite::Import { file, token } => {
                check(
                    token.len() == 64
                        && token
                            .bytes()
                            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
                )?;
                let file = question_file::decode(rules, file)?;
                self.checked_write(path, user, |tx| {
                    question_import::commit(rules, tx, user, lang, file, &token, now)
                })
            }
            AssessmentWrite::Archive { material } => self.checked_write(path, user, |tx| {
                materials::save(rules, tx, user, lang, material, now)
            }),
        }
    }
}

fn js_space(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}
fn forbidden(c: char) -> bool {
    c < ' ' && !matches!(c, '\t' | '\n' | '\r')
}

// Match normalizedAssessmentText for all assessment identities. ECMAScript treats
// the BOM as whitespace and keeps U+0085, unlike Rust's split_whitespace.
fn assessment_text(value: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    value
        .nfkc()
        .collect::<String>()
        .trim_matches(js_space)
        .to_lowercase()
        .split(js_space)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn material_key(lang: Language, value: &str) -> Result<String, Error> {
    hash((lang, assessment_text(value)))
}

struct Paper {
    summary: Value,
    slots: Vec<Value>,
    id: String,
    opened_at: String,
    submitted_at: Option<String>,
    request: Value,
    answers: Option<Value>,
    is_check: bool,
}
impl Paper {
    fn header(
        rules: &Resources,
        row: &rusqlite::Row<'_>,
        count: usize,
        lang: Language,
    ) -> Result<Self, Error> {
        let id: String = row.get("id")?;
        let opened_at: String = row.get("opened_at")?;
        let submitted_at: Option<String> = row.get("submitted_at")?;
        let revision = u64::from(row.get::<_, u32>("revision")?);
        let mode: String = row.get("mode")?;
        let is_check = mode == "check";
        let summary = json!({"id":id,"mode":mode,"openedAt":opened_at,
            "submittedAt":submitted_at,"revision":revision,"count":count});
        rules.validate("header", &summary)?;
        let request = rules.parse("request", row.get("request_json")?)?;
        check(
            request["requestId"] == row.get::<_, String>("request_id")?
                && request["mode"] == mode
                && row.get::<_, String>("scorer")? == "objective-v1"
                && (!is_check || (count == 3 && lang == Language::En)),
        )?;
        if let Some(origins) = request.get("origins") {
            check(array(origins)?.len() == count)?;
        }
        if let Some(at) = &submitted_at {
            check(millis(at)? >= millis(&opened_at)?)?;
        }
        let mut slots = Vec::new();
        if let Some(syllabus) = request.get("syllabus") {
            slots = coverage::slots(syllabus, lang)?
                .into_iter()
                .map(|i| syllabus["rows"][i].clone())
                .collect();
            check(slots.len() == count)?;
        }
        Ok(Self {
            id,
            opened_at,
            submitted_at,
            request,
            answers: None,
            is_check,
            summary,
            slots,
        })
    }
    fn load(
        rules: &Resources,
        row: &rusqlite::Row<'_>,
        count: usize,
        lang: Language,
    ) -> Result<Self, Error> {
        let mut paper = Self::header(rules, row, count, lang)?;
        let revision = number(&paper.summary["revision"])?;
        let submitted_at = &paper.submitted_at;
        let draft: Option<String> = row.get("draft_json")?;
        let submission: Option<String> = row.get("submission_json")?;
        check(
            submitted_at.is_some() == submission.is_some()
                && !(submission.is_some() && draft.is_some()),
        )?;
        let answers = match submission.or(draft) {
            None => {
                check(revision == 0)?;
                None
            }
            Some(raw) => {
                let saved = if submitted_at.is_some() {
                    "submission"
                } else {
                    "draft"
                };
                let a = rules.parse(saved, raw)?;
                check(
                    number(&a["revision"])?.checked_add(1) == Some(revision)
                        && array(&a["answers"])?.len() == count,
                )?;
                if submitted_at.is_some() {
                    check(array(&a["results"])?.len() == count)?;
                }
                Some(a)
            }
        };
        paper.answers = answers;
        Ok(paper)
    }
    fn verify(&self, items: &[Item], lang: Language) -> Result<(), Error> {
        let mut keys = HashSet::new();
        let mut materials = HashSet::new();
        for (i, q) in items.iter().enumerate() {
            check(
                q.state != "pending"
                    && keys.insert(&q.key)
                    && (q.kind == "bundled") == self.is_check,
            )?;
            if let Some(origins) = self.request.get("origins") {
                check(origins[i] == q.origin)?;
            }
            if let Some(slot) = self.slots.get(i) {
                check(materials.insert(&q.material) && coverage::matches(slot, &q.content))?;
            }
            if let Some(a) = &self.answers {
                let answer = text(&a["answers"][i])?;
                check(answer.encode_utf16().count() <= 500)?;
                if self.submitted_at.is_none() && answer.is_empty() {
                    continue;
                }
                let correct = q.grade(answer, lang)?;
                if self.submitted_at.is_some() {
                    check(a["results"][i] == correct)?;
                }
            }
        }
        Ok(())
    }
}

const PAPER_ITEMS:&str=
            "SELECT i.ordinal,i.origin_id,o.version_id,o.source_key,o.external_id,o.revision,o.provenance_json,
                    v.material_key,v.item_key,v.skill_id,v.content_json,v.state
             FROM assessment_paper_items i
             LEFT JOIN assessment_origins o ON i.origin_id=o.id AND o.user_id=?1 AND o.language=?2
                 AND i.user_id=o.user_id AND i.language=o.language
             LEFT JOIN assessment_versions v ON o.version_id=v.id AND v.user_id=?1 AND v.language=?2
             WHERE i.paper_id=?3 ORDER BY i.ordinal";

fn snapshot(
    rules: &Resources,
    row: &rusqlite::Row<'_>,
    items: &mut rusqlite::Statement<'_>,
    user: &str,
    lang: Language,
) -> Result<(Paper, Vec<Item>), Error> {
    let mut paper_items = items.query(params![user, lang.code(), row.get::<_, String>("id")?])?;
    let mut stored = Vec::new();
    while let Some(item) = paper_items.next()? {
        check(item.get::<_, u32>("ordinal")? as usize == stored.len() && stored.len() < 50)?;
        stored.push(Item::load(rules, item, user, lang)?);
    }
    let paper = Paper::load(rules, row, stored.len(), lang)?;
    paper.verify(&stored, lang)?;
    Ok((paper, stored))
}

enum Output<'a> {
    History(&'a mut Vec<Entry>),
    Reading(&'a mut Vec<profile::Event>),
}

struct Exposure {
    opened: HashSet<String>,
    archived: HashMap<String, String>,
}

impl Resources {
    pub(in crate::desktop) fn today_practice(
        &self,
        db: &Connection,
        user: &str,
        lang: Language,
        now: i64,
    ) -> Result<Value, Error> {
        recommend::today(self, db, user, lang, now)
    }

    pub(super) fn assessment(
        &self,
        db: &Connection,
        user: &str,
        lang: Language,
        out: &mut Vec<Entry>,
    ) -> Result<(), Error> {
        self.scan(db, user, lang, Output::History(out)).map(|_| ())
    }

    fn scan(
        &self,
        db: &Connection,
        user: &str,
        lang: Language,
        mut output: Output<'_>,
    ) -> Result<Exposure, Error> {
        let mut papers=db.prepare("SELECT * FROM assessment_papers WHERE user_id=?1 AND language=?2 ORDER BY opened_at,rowid")?;
        let mut rows = papers.query(params![user, lang.code()])?;
        let mut items = db.prepare(PAPER_ITEMS)?;
        let archived = dates(
            db,
            user,
            lang,
            "SELECT material_key,min(created_at) FROM reading_materials
            WHERE user_id=?1 AND language=?2 GROUP BY material_key",
        )?;
        let imported = dates(
            db,
            user,
            lang,
            "SELECT v.material_key,min(o.created_at) FROM assessment_origins o
            JOIN assessment_versions v ON v.id=o.version_id WHERE o.user_id=?1 AND o.language=?2
            AND o.source_key LIKE 'file:%' GROUP BY v.material_key",
        )?;
        let mut encountered = HashSet::new();
        let mut materials = HashSet::new();
        while let Some(row) = rows.next()? {
            let (paper, stored) = snapshot(self, row, &mut items, user, lang)?;
            for (ordinal, q) in stored.into_iter().enumerate() {
                // Drafts and later-excluded items still count as exposure to the material.
                let first = encountered.insert(q.key.clone());
                let fresh = materials.insert(q.material.clone());
                let (Some(at), Some(saved)) = (&paper.submitted_at, &paper.answers) else {
                    continue;
                };
                let archived = archived.get(&q.material).is_some_and(|time| time <= at);
                let known = paper.is_check
                    && (archived || imported.get(&q.material).is_some_and(|time| time <= at));
                let id = hash(("assessment", user, lang, &paper.id, ordinal))?;
                let task = Task {
                    kind: q.kind,
                    kind_of_question: text(&q.content["type"])?.into(),
                    level: q.content["level"].as_str().map(String::from),
                };
                let correct = saved["results"][ordinal] == true;
                let assistance = text(&saved["assistance"])?;
                let out = match &mut output {
                    Output::Reading(events) => {
                        if paper.is_check
                            && q.source["parser"] == "reading-v1"
                            && q.content["skillId"] == self.reading_skill
                        {
                            let answer = text(&q.content["answer"])?;
                            let judgment = match answer {
                                "A" => "supported",
                                "B" => "contradicted",
                                "C" => "missing",
                                _ => return Err(Error::Invalid),
                            };
                            let confusion = match (answer, text(&saved["answers"][ordinal])?) {
                                ("C", "B") => Some("missing-as-false"),
                                ("B", "C") => Some("false-as-missing"),
                                _ => None,
                            };
                            events.push(profile::Event {
                                reference: id,
                                paper_id: paper.id.clone(),
                                ordinal,
                                opened_at: paper.opened_at.clone(),
                                submitted_at: at.clone(),
                                skill_id: self.reading_skill.clone(),
                                material_key: q.material,
                                item_key: q.key,
                                version_id: q.version,
                                correct,
                                seen: !first,
                                new_material: fresh && !known,
                                assistance: assistance.into(),
                                confusion,
                                state: q.state,
                                task,
                                judgment,
                                opened: millis(&paper.opened_at)?,
                                submitted: millis(at)?,
                            });
                        }
                        continue;
                    }
                    Output::History(out) if q.state == "approved" => out,
                    _ => continue,
                };
                let mut e = Entry::new("assessment", id, at, text(&q.content["skillId"])?.into())?;
                e.exposure(!first);
                e.assistance = assistance.into();
                e.correct = Some(u64::from(correct));
                e.topic = Some(
                    if q.content["passage"].as_str().is_some_and(|s| !s.is_empty()) {
                        "READING"
                    } else if task.kind_of_question == "choice" {
                        "CHOICE"
                    } else {
                        "FILL_BLANK"
                    },
                );
                e.task = Some(task);
                e.new_material = Some(fresh && !known);
                e.target = Some(Target {
                    paper_id: paper.id.clone(),
                    ordinal,
                    archived,
                    version_id: q.version,
                    origin_id: q.origin,
                    opened_at: paper.opened_at.clone(),
                    submitted_at: at.clone(),
                    opened: millis(&paper.opened_at)?,
                    submitted: millis(at)?,
                });
                out.push(e);
            }
        }
        Ok(Exposure {
            opened: materials,
            archived,
        })
    }
}

fn dates(
    db: &Connection,
    user: &str,
    lang: Language,
    sql: &str,
) -> Result<HashMap<String, String>, Error> {
    Ok(db
        .prepare(sql)?
        .query_map(params![user, lang.code()], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?)
}
